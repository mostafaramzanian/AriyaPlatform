'use client';

import * as React from 'react';
import Link from 'next/link';
import {
  ArrowLeft,
  BadgeCheck,
  Ban,
  Building2,
  ChevronLeft,
  ChevronRight,
  ClipboardList,
  Download,
  LayoutGrid,
  Pencil,
  PieChart,
  RefreshCw,
  RotateCcw,
  Search,
  UserCheck,
  UserPlus,
  UserX,
  Users,
  X,
} from 'lucide-react';

import { CoreApiError } from '@/lib/core-http';
import { useReloadToken } from '@/hooks/use-reload-token';
import { useCorePermissions } from '@/components/core/useCorePermissions';
import { CoreEmpty, CoreError, CoreForbidden, CoreLoading } from '@/components/core/CoreStates';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, type SelectOption } from '@/components/ui/select';
import { csvCell } from '@/lib/csv';
import {
  HR_DEFAULT_PAGE_SIZE,
  HR_SENIORITY_BANDS,
  createHrPosition,
  fetchHrPositions,
  fetchHrPositionSummary,
  fetchHrUnits,
  hrSeniorityBandLabel,
  setHrPositionStatus,
  updateHrPosition,
  type HrOrganizationUnit,
  type HrPosition,
  type HrPositionSummary,
  type HrRecordStatus,
} from '@/lib/hr-api';
import { HrCard, HrNotice } from './hr-ui';

/**
 * Phase 51-HR-2: the position catalogue — `/admin/hr/positions`.
 *
 * A POSITION IS A SLOT DEFINITION, NOT A PERSON AND NOT A HEADCOUNT. It belongs to exactly
 * one organization unit, two people may share it (nothing in the domain forbids job-sharing),
 * and a VACANCY is simply a position with no current holder — a state, not a row to delete.
 * This screen therefore offers no delete and no "assign" control: a person's position is an
 * employment interval, which is edited on the personnel file where history is preserved.
 *
 * PERMISSIONS, EXACTLY AS THE CONTROLLER DECLARES THEM: `hr.positions.read` gates the paged
 * list and the detail read; `hr.positions.manage` gates create, the title/unit move and the
 * (de)activation route. `hr.organization.read` is required as well for the unit picker — a
 * position cannot be created without a unit, so a manager who cannot read the chart is told
 * that plainly rather than being shown an empty dropdown. No request is issued for a
 * permission the caller lacks; each would be a guaranteed 403.
 *
 * THE EDIT FORM CAN MOVE A POSITION BETWEEN UNITS. That is deliberate and safe: employment
 * intervals reference the POSITION id, so re-parenting the slot re-labels it and every past
 * interval keeps pointing at the same id. An employee's unit is NOT editable this way — that
 * is an effective-dated transfer on the personnel file.
 */

const POSITIONS_READ = 'hr.positions.read';
const POSITIONS_MANAGE = 'hr.positions.manage';
const ORGANIZATION_READ = 'hr.organization.read';

const SEARCH_DEBOUNCE_MS = 350;

interface Filters {
  search: string;
  organizationUnitId: string;
  /** The design's single «وضعیت جایگاه» select — maps to status/vacancy params. */
  lifecycle: '' | 'ACTIVE' | 'INACTIVE' | 'VACANT';
  seniorityBand: string;
}

const EMPTY_FILTERS: Filters = {
  search: '',
  organizationUnitId: '',
  lifecycle: '',
  seniorityBand: '',
};

/** The create form's initial values — every field begins genuinely empty. */
/** A blank select value means "no filter", which the query builder then omits entirely. */
function orUndefined(value: string): string | undefined {
  return value.length > 0 ? value : undefined;
}

const EMPTY_POSITION_FORM: PositionForm = {
  code: '',
  title: '',
  organizationUnitId: '',
  seniorityBand: '',
  grade: '',
  capacity: '1',
};

/**
 * The EDIT form's initial values.
 *
 * `code` is carried but rendered disabled: it is the position's identity and
 * `UpdatePositionDto` has no such field, so the form shows the real value rather than an
 * empty box that would suggest it can be changed.
 */
function toForm(position: HrPosition): PositionForm {
  return {
    code: position.code,
    title: position.title,
    organizationUnitId: position.organizationUnitId,
    seniorityBand: (position.seniorityBand as PositionForm['seniorityBand']) ?? '',
    grade: position.grade === null || position.grade === undefined ? '' : String(position.grade),
    capacity: String(position.capacity ?? 1),
  };
}

interface PositionForm {
  code: string;
  title: string;
  organizationUnitId: string;
  seniorityBand: '' | 'EXECUTIVE' | 'MANAGERIAL' | 'SPECIALIST' | 'STAFF';
  /** Empty = unset; the number inputs keep the raw text so typing is not fought. */
  grade: string;
  capacity: string;
}

/**
 * The create/edit form.
 *
 * ONE COMPONENT FOR BOTH because the two differ by exactly one thing: `code` is immutable
 * after creation (`UpdatePositionDto` has no such field, and the global
 * `forbidNonWhitelisted` pipe would reject the whole request), so it is rendered read-only
 * while editing. Two components would be two places for the unit picker to drift.
 */
function PositionFormPanel({
  mode,
  units,
  initial,
  isSaving,
  error,
  onCancel,
  onSubmit,
}: {
  mode: 'create' | 'edit';
  units: HrOrganizationUnit[];
  /** Ignored while creating. */
  initial: PositionForm;
  isSaving: boolean;
  error: string | null;
  onCancel: () => void;
  onSubmit: (form: PositionForm) => void;
}) {
  const [form, setForm] = React.useState<PositionForm>(initial);
  const [localError, setLocalError] = React.useState<string | null>(null);

  const unitOptions: SelectOption[] = [
    { value: '', label: 'انتخاب واحد سازمانی' },
    ...units.map((unit) => ({ value: unit.id, label: `${unit.name} (${unit.code})` })),
  ];

  const submit = (event: React.FormEvent) => {
    event.preventDefault();

    // The code is a stable machine key: `A-Z 0-9 . _ / -`, matching `HR_CODE_PATTERN`.
    // Checking it here spends no round trip on a rule the form already states.
    if (mode === 'create' && !/^[A-Z0-9][A-Z0-9._/-]{0,63}$/.test(form.code.trim())) {
      setLocalError('کد سمت باید با حرف یا رقم لاتین آغاز شود و فقط شامل A-Z، ۰-۹، «. _ / -» باشد.');
      return;
    }

    if (form.title.trim().length === 0) {
      setLocalError('عنوان سمت الزامی است.');
      return;
    }

    if (form.organizationUnitId.length === 0) {
      setLocalError('انتخاب واحد سازمانی الزامی است.');
      return;
    }

    // گرید شغلی — optional, but when present it must land inside the API's 1..99
    // contract rather than escape as a 400.
    if (form.grade.trim().length > 0) {
      const grade = Number(form.grade);
      if (!Number.isInteger(grade) || grade < 1 || grade > 99) {
        setLocalError('گرید پایه شغلی باید عدد صحیحی بین ۱ تا ۹۹ باشد.');
        return;
      }
    }

    const capacity = Number(form.capacity);
    if (!Number.isInteger(capacity) || capacity < 1 || capacity > 9999) {
      setLocalError('ظرفیت تصدی باید عدد صحیحی حداقل ۱ باشد.');
      return;
    }

    setLocalError(null);
    onSubmit({ ...form, code: form.code.trim(), title: form.title.trim() });
  };

  return (
    <form onSubmit={submit} data-testid={`hr-position-form-${mode}`}>
      <HrCard title={mode === 'create' ? 'افزودن سمت' : 'ویرایش سمت'}>
        <div className="grid gap-4 sm:grid-cols-2">
          <Input
            id="hr-position-code"
            name="code"
            label="کد سمت"
            required={mode === 'create'}
            // The code is the position's identity: it is set once and never rewritten, so
            // editing shows it disabled rather than pretending it is a mutable field.
            disabled={mode === 'edit'}
            value={form.code}
            onChange={(event) => setForm((prev) => ({ ...prev, code: event.target.value }))}
          />
          <Input
            id="hr-position-title"
            name="title"
            label="عنوان سمت"
            required
            value={form.title}
            onChange={(event) => setForm((prev) => ({ ...prev, title: event.target.value }))}
          />
          <Select
            id="hr-position-unit"
            name="organizationUnitId"
            label="واحد سازمانی بالادست"
            required
            value={form.organizationUnitId}
            options={unitOptions}
            onChange={(event) =>
              setForm((prev) => ({ ...prev, organizationUnitId: event.target.value }))
            }
          />
          <Select
            id="hr-position-seniority-band"
            name="seniorityBand"
            label="رده ارشدیت سازمانی"
            value={form.seniorityBand}
            options={[
              { value: '', label: 'انتخاب رده ارشدیت' },
              { value: 'EXECUTIVE', label: 'مدیر ارشد اجرایی (C-Level / Director)' },
              { value: 'MANAGERIAL', label: 'سرپرست واحد / تیم لید' },
              { value: 'SPECIALIST', label: 'کارشناس ارشد / متخصص ارشد' },
              { value: 'STAFF', label: 'کارشناس عملیاتی' },
            ]}
            onChange={(event) =>
              setForm((prev) => ({
                ...prev,
                seniorityBand: event.target.value as PositionForm['seniorityBand'],
              }))
            }
          />
          <Input
            id="hr-position-capacity"
            name="capacity"
            label="ظرفیت تصدی (تعداد پرسنل مجاز)"
            type="number"
            min={1}
            max={9999}
            required
            dir="ltr"
            className="text-start"
            value={form.capacity}
            onChange={(event) => setForm((prev) => ({ ...prev, capacity: event.target.value }))}
          />
          <Input
            id="hr-position-grade"
            name="grade"
            label="گرید پایه شغلی"
            type="number"
            min={1}
            max={99}
            dir="ltr"
            className="text-start"
            hint="عدد صحیح ۱ تا ۹۹ در مقیاس گریدینگ سازمان"
            value={form.grade}
            onChange={(event) => setForm((prev) => ({ ...prev, grade: event.target.value }))}
          />
        </div>

        {(localError ?? error) && <HrNotice tone="error" message={localError ?? error ?? ''} />}

        <div className="flex flex-wrap gap-2">
          <Button
            type="submit"
            disabled={isSaving}
            data-testid={`hr-position-${mode}-submit`}
            className="mt-4"
          >
            {isSaving ? 'در حال ذخیره...' : 'ذخیره'}
          </Button>
          <Button
            type="button"
            onClick={onCancel}
            disabled={isSaving}
            className="mt-4 bg-muted text-foreground hover:bg-muted/80"
          >
            انصراف
          </Button>
        </div>
      </HrCard>
    </form>
  );
}


/**
 * The position catalogue.
 *
 * FILTER CHANGES AND PAGE CHANGES ARE ONE PIECE OF STATE (`query`): every filter change
 * replaces the whole query and resets the page to 1 in the same update, so the screen can
 * never fetch page 3 of the previous filter while showing the new one.
 */
export function HrPositionsView() {
  const { permissions, isLoading: isPermissionsLoading } = useCorePermissions(true);

  const canRead = permissions.includes(POSITIONS_READ);
  const canManage = permissions.includes(POSITIONS_MANAGE);
  const canReadOrganization = permissions.includes(ORGANIZATION_READ);

  const [query, setQuery] = React.useState<{ filters: Filters; page: number }>({
    filters: EMPTY_FILTERS,
    page: 1,
  });
  const [searchInput, setSearchInput] = React.useState('');

  const [items, setItems] = React.useState<HrPosition[]>([]);
  const [total, setTotal] = React.useState(0);
  const [isLoading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  const [status, setStatus] = React.useState<number | null>(null);
  // Re-arms loading/cleared/error-status in the retry handler (same commit as
  // the token bump) and re-arms on query changes in the render adjustment
  // below, so the list effect needs no in-effect setter resets. First mount is
  // covered by the initial `isLoading: true`.
  const { token: reloadToken, reload: reloadList } = useReloadToken(setLoading, setError);
  const reload = () => {
    reloadList();
    setStatus(null);
  };

  /** The KPI strip — OPTIONAL: its failure dims the cards, never the page. */
  const [summary, setSummary] = React.useState<HrPositionSummary | null>(null);

  // A query change is a NEW read: re-arm the list in the same commit the
  // change commits (the removed in-effect setters used to arm one render
  // later). The comparison is field-wise — the builders mint a fresh object
  // even for a no-op select, and arming without a following fetch would strand
  // the spinner. The fields mirror the list effect's dependency list, and that
  // effect early-returns on unsettled permissions without touching state, so
  // no arm is needed for the gate transition. The debounce path changes
  // `query` from a timer (`setQuery` inside `setTimeout`), so no event handler
  // can arm it there, and an effect-body setter is barred by
  // `react-hooks/set-state-in-effect`.
  const [prevQuery, setPrevQuery] = React.useState(query);
  const queryInputsChanged =
    prevQuery.page !== query.page ||
    prevQuery.filters.search !== query.filters.search ||
    prevQuery.filters.lifecycle !== query.filters.lifecycle ||
    prevQuery.filters.organizationUnitId !== query.filters.organizationUnitId ||
    prevQuery.filters.seniorityBand !== query.filters.seniorityBand;
  if (queryInputsChanged) {
    setPrevQuery(query);
    setLoading(true);
    setError(null);
    setStatus(null);
  }

  const [units, setUnits] = React.useState<HrOrganizationUnit[]>([]);

  /** null while closed; `'create'`, or the id of the row being edited. */
  const [panel, setPanel] = React.useState<'create' | string | null>(null);
  const [isSaving, setSaving] = React.useState(false);
  const [formError, setFormError] = React.useState<string | null>(null);
  const [notice, setNotice] = React.useState<string | null>(null);
  const [rowError, setRowError] = React.useState<string | null>(null);
  const [busyId, setBusyId] = React.useState<string | null>(null);

  /** Row checkboxes — real selection state for the bulk column the design shows. */
  const [selected, setSelected] = React.useState<Set<string>>(new Set());

  const applyFilter = <K extends keyof Filters>(key: K, value: Filters[K]) => {
    // Arm only when this call actually moves an effect input: a no-op select
    // (same value, fresh object identity) refires nothing and must not strand
    // the spinner. The unconditional `page: 1` below also counts — paging back
    // to the first page IS a new read.
    const willChange = value !== query.filters[key] || query.page !== 1;
    if (willChange) {
      setLoading(true);
      setError(null);
      setStatus(null);
    }
    setQuery((prev) => ({ filters: { ...prev.filters, [key]: value }, page: 1 }));
  };

  const resetFilters = () => {
    setSearchInput('');
    setLoading(true);
    setError(null);
    setStatus(null);
    setQuery({ filters: EMPTY_FILTERS, page: 1 });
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

  // The paged list is the read the search box and the filters drive.
  React.useEffect(() => {
    if (isPermissionsLoading || !canRead) return;

    let cancelled = false;

    fetchHrPositions({
      search: query.filters.search,
      organizationUnitId: orUndefined(query.filters.organizationUnitId),
      seniorityBand: orUndefined(query.filters.seniorityBand),
      // The single lifecycle select maps to the two real parameters:
      // VACANT = an ACTIVE slot with no open interval (server-derived).
      status:
        query.filters.lifecycle === 'VACANT'
          ? undefined
          : query.filters.lifecycle === ''
            ? undefined
            : query.filters.lifecycle,
      vacancy: query.filters.lifecycle === 'VACANT' ? 'VACANT' : undefined,
      page: query.page,
      pageSize: HR_DEFAULT_PAGE_SIZE,
    })
      .then((page) => {
        if (cancelled) return;
        setItems(page.items);
        setTotal(page.total);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setLoading(false);
        setError(err instanceof Error ? err.message : 'دریافت فهرست سمت‌ها با خطا مواجه شد.');
        setStatus(err instanceof CoreApiError ? err.status : null);
      });

    return () => {
      cancelled = true;
    };
  }, [
    isPermissionsLoading,
    canRead,
    query.filters.search,
    query.filters.lifecycle,
    query.filters.organizationUnitId,
    query.filters.seniorityBand,
    query.page,
    reloadToken,
  ]);

  // The KPI strip: an optional aggregate — its 403/failure dims the cards to «—»
  // rather than vetoing the catalogue (same rule as the HR dashboard slices).
  React.useEffect(() => {
    if (isPermissionsLoading || !canRead) return;
    let cancelled = false;
    fetchHrPositionSummary()
      .then((data) => {
        if (!cancelled) setSummary(data);
      })
      .catch(() => {
        if (!cancelled) setSummary(null);
      });
    return () => {
      cancelled = true;
    };
  }, [isPermissionsLoading, canRead, reloadToken]);

  /**
   * The unit catalogue feeds BOTH the «همه واحدها» filter and the form's picker —
   * one read, one grant (`hr.organization.read`). Without it the unit filter is
   * simply not offered; the form separately states the missing grant.
   */
  React.useEffect(() => {
    if (isPermissionsLoading || !canRead || !canReadOrganization) return;

    let cancelled = false;

    fetchHrUnits({ pageSize: 100 })
      .then((page) => {
        if (cancelled) return;
        setUnits(page.items);
      })
      .catch(() => {
        // A failed catalogue read degrades to a missing filter, never a broken page.
        if (!cancelled) setUnits([]);
      });

    return () => {
      cancelled = true;
    };
  }, [isPermissionsLoading, canRead, canReadOrganization]);

  const handleCreate = (form: PositionForm) => {
    setSaving(true);
    setFormError(null);

    createHrPosition({
      code: form.code,
      title: form.title,
      organizationUnitId: form.organizationUnitId,
      ...(form.seniorityBand ? { seniorityBand: form.seniorityBand } : {}),
      ...(form.grade.trim().length > 0 ? { grade: Number(form.grade) } : {}),
      capacity: Number(form.capacity),
    })
      .then((created) => {
        setSaving(false);
        setPanel(null);
        setNotice(`سمت «${created.title}» ثبت شد.`);
        reload();
      })
      .catch((err: unknown) => {
        setSaving(false);
        setFormError(err instanceof Error ? err.message : 'ثبت سمت با خطا مواجه شد.');
      });
  };

  const handleUpdate = (id: string, form: PositionForm) => {
    setSaving(true);
    setFormError(null);

    // `code` is deliberately NOT in this payload: `UpdatePositionDto` has no such field,
    // and the global `forbidNonWhitelisted` pipe would reject the whole request.
    updateHrPosition(id, {
      title: form.title,
      organizationUnitId: form.organizationUnitId,
      // Clearing is a real edit: the blank select/input sends `null`, not omission.
      seniorityBand: form.seniorityBand === '' ? null : form.seniorityBand,
      grade: form.grade.trim().length === 0 ? null : Number(form.grade),
      capacity: Number(form.capacity),
    })
      .then((updated) => {
        setSaving(false);
        setPanel(null);
        setNotice(`سمت «${updated.title}» به‌روزرسانی شد.`);
        reload();
      })
      .catch((err: unknown) => {
        setSaving(false);
        setFormError(err instanceof Error ? err.message : 'به‌روزرسانی سمت با خطا مواجه شد.');
      });
  };

  /** A position is RETIRED, never deleted — employment history still points at it. */
  const handleToggleStatus = (position: HrPosition) => {
    const next: HrRecordStatus = position.status === 'ACTIVE' ? 'INACTIVE' : 'ACTIVE';

    setBusyId(position.id);
    setRowError(null);

    setHrPositionStatus(position.id, next)
      .then(() => {
        setBusyId(null);
        setNotice(
          next === 'ACTIVE'
            ? `سمت «${position.title}» فعال شد.`
            : `سمت «${position.title}» غیرفعال شد.`,
        );
        reload();
      })
      .catch((err: unknown) => {
        setBusyId(null);
        setRowError(err instanceof Error ? err.message : 'تغییر وضعیت سمت با خطا مواجه شد.');
      });
  };

  /** «خروجی اکسل» — a REAL CSV of the loaded page, through the shared csv boundary. */
  const exportCsv = () => {
    const rows = items.map((position) => [
      position.code,
      position.title,
      position.organizationUnit?.name ?? '',
      hrSeniorityBandLabel(position.seniorityBand),
      position.grade === null || position.grade === undefined ? '' : String(position.grade),
      String(position.capacity ?? 1),
      (position.holders ?? [])
        .map((h) => [h.firstName, h.lastName].filter(Boolean).join(' ') || h.employeeCode)
        .join(' | '),
      position.status === 'INACTIVE'
        ? 'غیرفعال'
        : (position.holders ?? []).length === 0
          ? 'بلاتصدی'
          : 'فعال',
    ]);
    const csv = [
      ['کد سمت', 'عنوان جایگاه', 'واحد سازمانی', 'رده ارشدیت', 'گرید', 'ظرفیت', 'شاغل فعلی', 'وضعیت'],
      ...rows,
    ]
      .map((cols) => cols.map(csvCell).join(','))
      .join('\n');
    const blob = new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `positions-${new Date().toISOString().slice(0, 10)}.csv`;
    anchor.click();
    URL.revokeObjectURL(url);
  };

  const pageCount = Math.max(1, Math.ceil(total / HR_DEFAULT_PAGE_SIZE));
  const hasFilters =
    query.filters.search.trim().length > 0 ||
    query.filters.lifecycle.length > 0 ||
    query.filters.organizationUnitId.length > 0 ||
    query.filters.seniorityBand.length > 0;

  const unitFilterOptions: SelectOption[] = [
    { value: '', label: 'همه واحدهای سازمانی' },
    ...units.map((unit) => ({ value: unit.id, label: `${unit.name} (${unit.code})` })),
  ];

  const lifecycleOptions: SelectOption[] = [
    { value: '', label: 'همه وضعیت‌ها' },
    { value: 'ACTIVE', label: 'فعال' },
    { value: 'VACANT', label: 'بلاتصدی (خالی)' },
    { value: 'INACTIVE', label: 'غیرفعال' },
  ];

  const bandOptions: SelectOption[] = [
    { value: '', label: 'همه رده‌های ارشدیت' },
    ...HR_SENIORITY_BANDS.map((band) => ({ value: band, label: hrSeniorityBandLabel(band) })),
  ];

  const editing =
    panel !== null && panel !== 'create' ? items.find((row) => row.id === panel) ?? null : null;

  /** The create/edit form needs the unit catalogue, and it says so instead of showing an empty list. */
  const canCreate = canManage && canReadOrganization;

  /** The numbered pills around the current page, with an ellipsis for the gap. */
  const pagePills = React.useMemo(() => {
    const window = 2;
    const pages = new Set<number>([1, pageCount]);
    for (let p = Math.max(1, query.page - window); p <= Math.min(pageCount, query.page + window); p++) {
      pages.add(p);
    }
    return [...pages].sort((a, b) => a - b);
  }, [pageCount, query.page]);

  /** Avatars in the occupancy KPI: the first holders on the loaded page. */
  const holderAvatars = React.useMemo(() => {
    const names: string[] = [];
    for (const position of items) {
      for (const holder of position.holders ?? []) {
        names.push(
          [holder.firstName, holder.lastName].filter(Boolean).join(' ') || holder.employeeCode,
        );
        if (names.length >= 4) return names;
      }
    }
    return names;
  }, [items]);

  /** Donut segments from the REAL band aggregate. */
  const bandSegments = React.useMemo(() => {
    if (!summary) return [];
    const colors: Record<string, string> = {
      EXECUTIVE: '#818cf8',
      MANAGERIAL: '#38bdf8',
      SPECIALIST: '#34d399',
      STAFF: '#94a3b8',
    };
    const entries = HR_SENIORITY_BANDS.map((band) => ({
      band,
      count: summary.bands[band] ?? 0,
      color: colors[band],
    })).filter((entry) => entry.count > 0);
    const banded = entries.reduce((acc, entry) => acc + entry.count, 0);
    let offset = 0;
    return entries.map((entry) => {
      const pct = banded > 0 ? (entry.count / banded) * 100 : 0;
      const segment = { ...entry, pct, from: offset };
      offset += pct;
      return segment;
    });
  }, [summary]);

  const bandCount = bandSegments.length;
  const donutStyle =
    bandSegments.length > 0
      ? {
          background: `conic-gradient(${bandSegments
            .map((s) => `${s.color} ${s.from}% ${s.from + s.pct}%`)
            .join(', ')})`,
        }
      : undefined;

  const pageFrom = (query.page - 1) * HR_DEFAULT_PAGE_SIZE + 1;
  const pageTo = Math.min(total, query.page * HR_DEFAULT_PAGE_SIZE);

  const toggleRow = (id: string, on: boolean) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  };
  const allSelected = items.length > 0 && items.every((row) => selected.has(row.id));

  if (isPermissionsLoading) return <CoreLoading lines={5} />;

  if (!canRead) {
    return (
      <CoreForbidden message="برای مشاهده فهرست سمت‌ها به مجوز hr.positions.read نیاز دارید." />
    );
  }

  // A server-side 403 replaces the WHOLE surface (platform rule: no access → no partial UI).
  if (error !== null && status === 403) {
    return <CoreForbidden message={error} />;
  }

  return (
    <div data-testid="hr-positions" className="flex flex-col gap-5">
      {/* Breadcrumb + command header */}
      <div className="flex flex-col gap-2">
        <nav
          className="flex items-center gap-1 text-[11px] text-muted-foreground"
          aria-label="breadcrumb"
        >
          <span className="transition-colors hover:text-primary">مدیریت منابع انسانی</span>
          <ChevronLeft className="h-3 w-3" aria-hidden="true" />
          <span className="transition-colors hover:text-primary">تشکیلات و ساختار</span>
          <ChevronLeft className="h-3 w-3" aria-hidden="true" />
          <span className="font-semibold text-primary">جایگاه‌ها و سمت‌ها</span>
        </nav>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex flex-col gap-1">
            <div className="flex items-center gap-2">
              <h3 className="text-xl font-bold text-foreground">سمت‌ها و جایگاه‌های سازمانی</h3>
              <span
                data-testid="hr-position-active-chip"
                className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/10 px-2.5 py-1 text-[11px] font-medium text-emerald-600 dark:text-emerald-400"
              >
                <BadgeCheck className="h-3.5 w-3.5" aria-hidden="true" />
                {summary === null
                  ? '—'
                  : `${summary.active.toLocaleString('fa-IR')} جایگاه فعال`}
              </span>
            </div>
            <p className="text-sm text-muted-foreground">
              فهرست ساختار رسمی سمت‌ها به تفکیک واحد؛ هر سمت معرف یک صندلی سازمانی مستقل است، نه
              فرد منتسب به آن.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              data-testid="hr-position-export"
              onClick={exportCsv}
              disabled={items.length === 0}
              className="inline-flex items-center gap-2 rounded-lg bg-accent px-4 py-2 text-[13px] font-medium text-foreground shadow-sm transition-all hover:bg-accent/80 disabled:opacity-50"
            >
              <Download className="h-4 w-4" aria-hidden="true" />
              <span>خروجی اکسل</span>
            </button>
            {/* «تخصیص هوشمند» → a person's position is an employment interval, which
                lives on the personnel file — never on this catalogue. */}
            <Link
              href="/admin/hr/employees"
              data-testid="hr-position-smart-assign"
              className="inline-flex items-center gap-2 rounded-lg bg-accent px-4 py-2 text-[13px] font-medium text-foreground shadow-sm transition-all hover:bg-accent/80"
            >
              <UserPlus className="h-4 w-4" aria-hidden="true" />
              <span>تخصیص هوشمند</span>
            </Link>
            {canManage && (
              <button
                type="button"
                data-testid="hr-position-create-open"
                disabled={!canCreate}
                onClick={() => {
                  setFormError(null);
                  setNotice(null);
                  setPanel((prev) => (prev === 'create' ? null : 'create'));
                }}
                className="inline-flex items-center gap-2 rounded-lg bg-primary px-4 py-2 text-[13px] font-semibold text-primary-foreground shadow-lg transition-all hover:bg-primary/90 disabled:opacity-50"
              >
                {panel === 'create' ? (
                  <X className="h-4 w-4" aria-hidden="true" />
                ) : (
                  <UserPlus className="h-4 w-4" aria-hidden="true" />
                )}
                <span>{panel === 'create' ? 'بستن فرم' : 'افزودن سمت جدید'}</span>
              </button>
            )}
          </div>
        </div>
      </div>

      {notice && <HrNotice tone="ok" message={notice} />}
      {rowError && <HrNotice tone="error" message={rowError} />}

      {/* The unit catalogue is a HARD requirement of the form, so its absence is stated
          rather than shown as an empty dropdown the operator cannot explain. */}
      {canManage && !canReadOrganization && (
        <HrNotice
          tone="error"
          message="برای افزودن یا ویرایش سمت، مجوز خواندن چارت سازمانی (hr.organization.read) نیز لازم است."
        />
      )}

      {canCreate && panel === 'create' && (
        <PositionFormPanel
          mode="create"
          units={units}
          initial={EMPTY_POSITION_FORM}
          isSaving={isSaving}
          error={formError}
          onCancel={() => setPanel(null)}
          onSubmit={handleCreate}
        />
      )}

      {editing && (
        <PositionFormPanel
          // A key per edited row, so the panel re-initialises from THAT position instead of
          // keeping whatever the previously opened row had filled in.
          key={editing.id}
          mode="edit"
          units={units}
          initial={toForm(editing)}
          isSaving={isSaving}
          error={formError}
          onCancel={() => setPanel(null)}
          onSubmit={(form) => handleUpdate(editing.id, form)}
        />
      )}

      {/* KPI strip — every figure is a real aggregate of this tenant. */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <div
          data-testid="hr-position-kpi-total"
          className="rounded-xl border border-border bg-card p-4 shadow-sm"
        >
          <div className="flex items-start justify-between">
            <div className="flex flex-col gap-1">
              <span className="text-[12px] text-muted-foreground">مجموع سمت‌های تعریف‌شده</span>
              <span className="text-3xl font-bold text-foreground">
                {summary === null ? '—' : summary.total.toLocaleString('fa-IR')}
              </span>
              <span className="text-[10.5px] text-emerald-600 dark:text-emerald-400">
                {summary === null || summary.createdThisQuarter === 0
                  ? 'جایگاه مصوب'
                  : `+${summary.createdThisQuarter.toLocaleString('fa-IR')} جایگاه جدید در فصل جاری`}
              </span>
            </div>
            <span className="rounded-lg bg-primary/10 p-2 text-primary">
              <ClipboardList className="h-5 w-5" aria-hidden="true" />
            </span>
          </div>
          <div className="mt-3 border-t border-border/60 pt-2">
            <div className="h-1 w-full rounded-full bg-muted">
              <div
                className="h-1 rounded-full bg-primary"
                style={{
                  width:
                    summary && summary.total > 0
                      ? `${Math.min(100, Math.round((summary.active / summary.total) * 100))}%`
                      : '0%',
                }}
              />
            </div>
            <p className="mt-1 text-[10px] text-muted-foreground">
              {summary === null || summary.total === 0
                ? 'ظرفیت چارت'
                : `${Math.round((summary.active / summary.total) * 100).toLocaleString('fa-IR')}٪ ظرفیت چارت`}
            </p>
          </div>
        </div>

        <div
          data-testid="hr-position-kpi-occupied"
          className="rounded-xl border border-border bg-card p-4 shadow-sm"
        >
          <div className="flex items-start justify-between">
            <div className="flex flex-col gap-1">
              <span className="text-[12px] text-muted-foreground">جایگاه‌های دارای تصدی</span>
              <span className="text-3xl font-bold text-emerald-600 dark:text-emerald-400">
                {summary === null ? '—' : summary.occupied.toLocaleString('fa-IR')}
              </span>
              <span className="text-[10.5px] text-muted-foreground">سمت اشغال‌شده</span>
            </div>
            <span className="rounded-lg bg-emerald-500/10 p-2 text-emerald-500">
              <UserCheck className="h-5 w-5" aria-hidden="true" />
            </span>
          </div>
          <div className="mt-3 flex items-center justify-between border-t border-border/60 pt-2">
            <div className="flex -space-x-2 space-x-reverse" dir="ltr">
              {holderAvatars.length === 0 ? (
                <span className="text-[10px] text-muted-foreground">بدون شاغل فعال</span>
              ) : (
                holderAvatars.map((name, index) => (
                  <span
                    key={index}
                    title={name}
                    className="flex h-6 w-6 items-center justify-center rounded-full border-2 border-card bg-primary/20 text-[9px] font-bold text-primary"
                  >
                    {name
                      .split(' ')
                      .filter(Boolean)
                      .slice(0, 2)
                      .map((part) => part[0])
                      .join('')}
                  </span>
                ))
              )}
            </div>
            <span className="text-[10.5px] font-semibold text-emerald-600 dark:text-emerald-400">
              {summary === null
                ? '—'
                : `نرخ تصدی ${summary.occupancyRate.toLocaleString('fa-IR')}٪`}
            </span>
          </div>
        </div>

        <div
          data-testid="hr-position-kpi-vacant"
          className="rounded-xl border border-border bg-card p-4 shadow-sm"
        >
          <div className="flex items-start justify-between">
            <div className="flex flex-col gap-1">
              <span className="text-[12px] text-muted-foreground">جایگاه‌های بلاتصدی (خالی)</span>
              <span className="text-3xl font-bold text-foreground">
                {summary === null ? '—' : summary.vacant.toLocaleString('fa-IR')}
              </span>
              <span className="text-[10.5px] text-muted-foreground">فرصت آماده جذب</span>
            </div>
            <span className="rounded-lg bg-sky-500/10 p-2 text-sky-500">
              <UserX className="h-5 w-5" aria-hidden="true" />
            </span>
          </div>
          <div className="mt-3 flex items-center justify-between border-t border-border/60 pt-2">
            <span className="text-[10px] text-muted-foreground">
              {summary === null ? '—' : `${summary.vacancyRate.toLocaleString('fa-IR')}٪ بلاتصدی`}
            </span>
            <Link
              href="/admin/hr/employees?new=1"
              className="text-[10.5px] text-primary hover:underline"
            >
              ثبت پرونده جدید
            </Link>
          </div>
        </div>

        <div
          data-testid="hr-position-kpi-bands"
          className="rounded-xl border border-border bg-card p-4 shadow-sm"
        >
          <div className="flex items-start justify-between">
            <div className="flex flex-col gap-1">
              <span className="text-[12px] text-muted-foreground">سطوح ارشدیت و گریدینگ</span>
              <span className="text-2xl font-bold text-foreground">
                {summary === null
                  ? '—'
                  : `${bandCount.toLocaleString('fa-IR')} رده کلان`}
              </span>
              <span className="text-[10.5px] text-muted-foreground">از C-Level تا کارشناسی</span>
            </div>
            <span className="rounded-lg bg-violet-500/10 p-2 text-violet-500">
              <PieChart className="h-5 w-5" aria-hidden="true" />
            </span>
          </div>
          <div className="mt-3 flex items-center gap-3 border-t border-border/60 pt-2">
            <div
              data-testid="hr-position-band-donut"
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-muted"
              style={donutStyle}
            >
              <span className="flex h-7 w-7 items-center justify-center rounded-full bg-card text-[9px] font-bold text-foreground">
                {summary === null ? '—' : summary.active.toLocaleString('fa-IR')}
              </span>
            </div>
            <ul className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
              {bandSegments.length === 0 ? (
                <li>رده‌بندی تعریف نشده است</li>
              ) : (
                bandSegments.map((segment) => (
                  <li key={segment.band} className="flex items-center gap-1.5">
                    <span
                      className="h-2 w-2 rounded-full"
                      style={{ backgroundColor: segment.color }}
                    />
                    {hrSeniorityBandLabel(segment.band)} ({segment.count.toLocaleString('fa-IR')})
                  </li>
                ))
              )}
            </ul>
          </div>
        </div>
      </div>

      {/* Filter bar */}
      <div className="rounded-xl border border-border bg-card p-3 shadow-sm">
        <div className="flex flex-col items-stretch gap-2 lg:flex-row lg:items-center">
          <div className="flex-1">
            <Input
              id="hr-position-search"
              name="positionSearch"
              placeholder="جستجو در عنوان سمت، کد شناسه سازمانی یا نام شاغل..."
              icon={<Search />}
              value={searchInput}
              onChange={(event) => setSearchInput(event.target.value)}
            />
          </div>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3 lg:w-auto lg:min-w-[30rem]">
            {canReadOrganization && (
              <Select
                id="hr-position-unit-filter"
                name="positionUnitFilter"
                value={query.filters.organizationUnitId}
                options={unitFilterOptions}
                onChange={(event) => applyFilter('organizationUnitId', event.target.value)}
              />
            )}
            <Select
              id="hr-position-status-filter"
              name="positionStatusFilter"
              icon={<Users />}
              value={query.filters.lifecycle}
              options={lifecycleOptions}
              onChange={(event) =>
                applyFilter('lifecycle', event.target.value as Filters['lifecycle'])
              }
            />
            <Select
              id="hr-position-band-filter"
              name="positionBandFilter"
              icon={<PieChart />}
              value={query.filters.seniorityBand}
              options={bandOptions}
              onChange={(event) => applyFilter('seniorityBand', event.target.value)}
            />
          </div>
          <button
            type="button"
            data-testid="hr-position-filter-reset"
            onClick={resetFilters}
            disabled={!hasFilters}
            title="بازنشانی فیلترها"
            className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground transition-all hover:bg-accent hover:text-foreground disabled:opacity-40"
          >
            <RefreshCw className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* The catalogue table */}
      {error ? (
        <CoreError message={error} onRetry={reload} />
      ) : isLoading ? (
        <CoreLoading lines={6} />
      ) : items.length === 0 ? (
        <CoreEmpty
          message={
            hasFilters ? 'هیچ سمتی با این فیلترها یافت نشد.' : 'هنوز سمتی ثبت نشده است.'
          }
        />
      ) : (
        <div className="overflow-x-auto rounded-xl border border-border bg-card shadow-sm">
          <table className="w-full min-w-[64rem] text-right" data-testid="hr-position-table">
            <thead className="border-b border-border bg-muted/40 text-[11px] font-medium text-muted-foreground">
              <tr>
                <th className="w-10 px-3 py-3">
                  <input
                    type="checkbox"
                    aria-label="انتخاب همه سمت‌های این صفحه"
                    checked={allSelected}
                    onChange={(event) =>
                      setSelected(event.target.checked ? new Set(items.map((i) => i.id)) : new Set())
                    }
                    className="h-4 w-4 accent-primary"
                  />
                </th>
                <th className="px-3 py-3">کد سمت</th>
                <th className="px-3 py-3">عنوان جایگاه سازمانی</th>
                <th className="px-3 py-3">واحد سازمانی تابعه</th>
                <th className="px-3 py-3">شاغل فعلی / ظرفیت تصدی</th>
                <th className="px-3 py-3">گرید شغلی</th>
                <th className="px-3 py-3">وضعیت جایگاه</th>
                <th className="px-3 py-3">عملیات</th>
              </tr>
            </thead>
            <tbody>
              {items.map((position) => {
                const holders = position.holders ?? [];
                const occupied = holders.length > 0;
                const inactive = position.status === 'INACTIVE';
                // Positions created before capacity existed carry NULL — show the schema
                // default rather than crashing on `.toLocaleString` of null.
                const capacity = position.capacity ?? 1;
                return (
                  <tr
                    key={position.id}
                    data-testid={`hr-position-row-${position.id}`}
                    className={`border-b border-border/60 transition-colors last:border-0 hover:bg-accent/40 ${
                      inactive ? 'opacity-60' : ''
                    }`}
                  >
                    <td className="px-3 py-3">
                      <input
                        type="checkbox"
                        aria-label={`انتخاب سمت ${position.code}`}
                        checked={selected.has(position.id)}
                        onChange={(event) => toggleRow(position.id, event.target.checked)}
                        className="h-4 w-4 accent-primary"
                      />
                    </td>
                    <td className="px-3 py-3">
                      <span
                        dir="ltr"
                        className="inline-block rounded-md bg-muted px-2 py-1 font-mono text-[11px] font-semibold text-primary"
                      >
                        {position.code}
                      </span>
                    </td>
                    <td className="px-3 py-3">
                      <div className="flex items-center gap-2.5">
                        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
                          <BadgeCheck className="h-4.5 w-4.5 h-[18px] w-[18px]" aria-hidden="true" />
                        </span>
                        <div className="flex flex-col">
                          <span className="text-sm font-semibold text-foreground">
                            {position.title}
                          </span>
                          <span className="text-[10.5px] text-muted-foreground">
                            رده ارشدیت: {hrSeniorityBandLabel(position.seniorityBand)}
                          </span>
                        </div>
                      </div>
                    </td>
                    <td className="px-3 py-3">
                      {position.organizationUnit ? (
                        <span className="inline-flex items-center gap-1.5 rounded-md bg-muted/70 px-2.5 py-1 text-[11px] text-foreground">
                          <Building2 className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
                          {position.organizationUnit.name}
                        </span>
                      ) : (
                        '—'
                      )}
                    </td>
                    <td className="px-3 py-3">
                      {occupied ? (
                        <div className="flex flex-col gap-0.5">
                          {holders.slice(0, 2).map((holder) => (
                            <div key={holder.employeeId} className="flex items-center gap-2">
                              <span className="flex h-6 w-6 items-center justify-center rounded-full bg-primary/15 text-[9px] font-bold text-primary">
                                {([holder.firstName, holder.lastName]
                                  .filter(Boolean)
                                  .join(' ') || holder.employeeCode)
                                  .split(' ')
                                  .filter(Boolean)
                                  .slice(0, 2)
                                  .map((part) => part[0])
                                  .join('')}
                              </span>
                              <span className="text-xs text-foreground">
                                {[holder.firstName, holder.lastName].filter(Boolean).join(' ') ||
                                  holder.employeeCode}
                              </span>
                            </div>
                          ))}
                          <span className="text-[10px] text-emerald-600 dark:text-emerald-400">
                            {holders.length.toLocaleString('fa-IR')} از{' '}
                            {capacity.toLocaleString('fa-IR')} نفر
                            {holders.length >= capacity ? ' (تکمیل)' : ''}
                          </span>
                        </div>
                      ) : (
                        <div className="flex items-center gap-2 text-muted-foreground">
                          <UserX className="h-5 w-5" aria-hidden="true" />
                          <div className="flex flex-col">
                            <span className="text-[12px] font-medium text-sky-500">
                              {inactive ? 'فاقد شاغل (مسدود شده)' : 'فاقد شاغل (در حال استخدام)'}
                            </span>
                            <span className="text-[10px]">
                              ۰ از {capacity.toLocaleString('fa-IR')} نفر
                            </span>
                          </div>
                        </div>
                      )}
                    </td>
                    <td className="px-3 py-3">
                      {position.grade === null || position.grade === undefined ? (
                        <span className="text-[11px] text-muted-foreground">—</span>
                      ) : (
                        <span className="inline-block rounded-md bg-muted px-2 py-1 text-[11px] text-foreground">
                          گرید {position.grade.toLocaleString('fa-IR')}
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-3">
                      {inactive ? (
                        <span
                          data-testid={`hr-position-lifecycle-${position.id}`}
                          className="inline-flex items-center gap-1.5 rounded-full bg-muted px-2.5 py-1 text-[11px] font-medium text-muted-foreground"
                        >
                          <span className="h-1.5 w-1.5 rounded-full bg-muted-foreground" />
                          غیرفعال
                        </span>
                      ) : occupied ? (
                        <span
                          data-testid={`hr-position-lifecycle-${position.id}`}
                          className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/10 px-2.5 py-1 text-[11px] font-medium text-emerald-600 dark:text-emerald-400"
                        >
                          <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                          فعال
                        </span>
                      ) : (
                        <span
                          data-testid={`hr-position-lifecycle-${position.id}`}
                          className="inline-flex items-center gap-1.5 rounded-full bg-sky-500/10 px-2.5 py-1 text-[11px] font-medium text-sky-500"
                        >
                          <span className="h-1.5 w-1.5 rounded-sm bg-sky-500" />
                          بلاتصدی
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-3">
                      {canManage ? (
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            data-testid={`hr-position-edit-${position.id}`}
                            data-tip="ویرایش سمت"
                            onClick={() => {
                              setFormError(null);
                              setNotice(null);
                              setPanel((prev) => (prev === position.id ? null : position.id));
                            }}
                            className="rounded-lg p-2 text-muted-foreground transition hover:bg-accent hover:text-foreground"
                          >
                            <Pencil className="h-4 w-4" aria-hidden="true" />
                          </button>
                          {/* Assigning a PERSON to this slot is an employment interval
                              — it lives on the personnel file, not this catalogue. */}
                          <Link
                            href="/admin/hr/employees"
                            data-tip="تخصیص شاغل در پرونده پرسنلی"
                            className="rounded-lg p-2 text-muted-foreground transition hover:bg-accent hover:text-foreground"
                          >
                            <UserPlus className="h-4 w-4" aria-hidden="true" />
                          </Link>
                          <button
                            type="button"
                            data-testid={`hr-position-toggle-${position.id}`}
                            data-tip={inactive ? 'فعال‌سازی مجدد' : 'غیرفعال‌سازی'}
                            disabled={busyId === position.id}
                            onClick={() => handleToggleStatus(position)}
                            className="rounded-lg p-2 text-muted-foreground transition hover:bg-accent hover:text-foreground disabled:opacity-40"
                          >
                            {inactive ? (
                              <RotateCcw className="h-4 w-4" aria-hidden="true" />
                            ) : (
                              <Ban className="h-4 w-4" aria-hidden="true" />
                            )}
                          </button>
                        </div>
                      ) : (
                        <span className="text-[11px] text-muted-foreground">—</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* Footer: «نمایش X تا Y از N» + numbered pills */}
      {!isLoading && !error && items.length > 0 && (
        <div className="flex flex-col items-center justify-between gap-3 rounded-xl border border-border bg-card px-4 py-3 sm:flex-row">
          <p className="text-[13px] text-muted-foreground" data-testid="hr-position-total">
            نمایش{' '}
            <strong className="text-foreground">{pageFrom.toLocaleString('fa-IR')}</strong> تا{' '}
            <strong className="text-foreground">{pageTo.toLocaleString('fa-IR')}</strong> از{' '}
            <strong className="text-foreground">{total.toLocaleString('fa-IR')}</strong> سمت مصوب
            سازمانی
          </p>
          {pageCount > 1 && (
            <div className="flex items-center gap-1">
              <button
                type="button"
                data-testid="hr-position-prev"
                title="صفحه قبلی"
                disabled={query.page <= 1 || isLoading}
                onClick={() => {
                  // Always moves `page` down (disabled at page 1), so the effect
                  // refires — arm in the same commit.
                  setLoading(true);
                  setError(null);
                  setStatus(null);
                  setQuery((prev) => ({ ...prev, page: Math.max(1, prev.page - 1) }));
                }}
                className="rounded-lg bg-muted p-2 text-muted-foreground transition hover:bg-accent hover:text-foreground disabled:opacity-40"
              >
                <ChevronRight className="h-4 w-4" aria-hidden="true" />
              </button>
              {pagePills.map((page, index) => {
                const gap = index > 0 && page - pagePills[index - 1] > 1;
                return (
                  <React.Fragment key={page}>
                    {gap && <span className="px-1 text-muted-foreground">…</span>}
                    <button
                      type="button"
                      data-testid={`hr-position-page-${page}`}
                      aria-current={page === query.page ? 'page' : undefined}
                      onClick={() => {
                        if (page === query.page) return;
                        setLoading(true);
                        setError(null);
                        setStatus(null);
                        setQuery((prev) => ({ ...prev, page }));
                      }}
                      className={`flex h-8 w-8 items-center justify-center rounded-lg text-[13px] font-medium transition ${
                        page === query.page
                          ? 'bg-primary font-semibold text-primary-foreground shadow-sm'
                          : 'bg-muted text-foreground hover:bg-accent'
                      }`}
                    >
                      {page.toLocaleString('fa-IR')}
                    </button>
                  </React.Fragment>
                );
              })}
              <button
                type="button"
                data-testid="hr-position-next"
                title="صفحه بعدی"
                disabled={query.page >= pageCount || isLoading}
                onClick={() => {
                  // Same: always moves `page` up, so the effect refires.
                  setLoading(true);
                  setError(null);
                  setStatus(null);
                  setQuery((prev) => ({ ...prev, page: prev.page + 1 }));
                }}
                className="rounded-lg bg-muted p-2 text-muted-foreground transition hover:bg-accent hover:text-foreground disabled:opacity-40"
              >
                <ChevronLeft className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
          )}
        </div>
      )}

      {/* Bottom organizational context card */}
      <div className="flex flex-col items-start justify-between gap-3 rounded-xl border border-border bg-card p-4 shadow-sm md:flex-row md:items-center">
        <div className="flex items-center gap-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary">
            <LayoutGrid className="h-5 w-5" aria-hidden="true" />
          </span>
          <div className="flex flex-col gap-0.5">
            <h4 className="text-sm font-semibold text-foreground">
              همگام‌سازی خودکار با چارت سازمانی آریا سیستم
            </h4>
            <p className="text-xs text-muted-foreground">
              هر تغییر در وضعیت یا انتساب جایگاه‌ها بلافاصله در نمودار گرافیکی ساختار سازمانی و
              پرونده‌های پرسنلی اعمال می‌شود.
            </p>
          </div>
        </div>
        <Link
          href="/admin/hr/organization/chart"
          data-testid="hr-position-open-chart"
          className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-accent px-4 py-2 text-[13px] font-medium text-primary transition-colors hover:bg-accent/80"
        >
          <span>مشاهده چارت گرافیکی</span>
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
        </Link>
      </div>
    </div>
  );
}
