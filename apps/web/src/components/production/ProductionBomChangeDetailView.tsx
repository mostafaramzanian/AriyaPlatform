'use client';

import * as React from 'react';
import Link from 'next/link';
import {
  ArrowLeft,
  Check,
  FileText,
  Layers,
  Lock,
  Pencil,
  Plus,
  Search,
  Send,
  ShieldCheck,
  Trash2,
  UserCheck,
} from 'lucide-react';

import { CoreError, CoreForbidden, CoreLoading } from '@/components/core/CoreStates';
import { useCorePermissions } from '@/components/core/useCorePermissions';
import { useAuth } from '@/components/providers/AuthProvider';
import { useRealtimeVersion } from '@/components/providers/RealtimeProvider';
import { CoreApiError } from '@/lib/core-http';
import { toPersianDigits } from '@/lib/calendar-api';
import {
  PRODUCTION_BOM_CHANGE_TYPES,
  PRODUCTION_DEFAULT_PAGE_SIZE,
  createProductionBomChangeItem,
  decideProductionBomChange,
  deleteProductionBomChangeItem,
  fetchProductionBom,
  fetchProductionBomChangeRequest,
  fetchProductionBomItems,
  submitProductionBomChange,
  updateProductionBomChange,
  updateProductionBomChangeItem,
  type ProductionBom,
  type ProductionBomChangeDetail,
  type ProductionBomChangeItem,
  type ProductionBomChangeType,
  type ProductionBomItem,
  type ProductionBomStatus,
} from '@/lib/production-api';
import {
  productionBomChangeTypeLabel,
  productionBomChangeTotal,
  productionBomStatusLabel,
  productionDateLabel,
  productionErrorCode,
  productionErrorMessage,
  productionManagerOpinionLabel,
  productionPartTypeLabel,
  productionServerMessage,
} from '@/lib/production-labels';
import {
  ProductionBomStatusBadge,
  ProductionCard,
  ProductionEmptyState,
  ProductionPageHeading,
} from './production-ui';
import { ProductionBomChangeTimeline } from './ProductionBomChangeTimeline';

/**
 * Phase PRODUCTION-BOM-CHANGE (Stitch Aria Industrial Core redesign): the change-request
 * screen — `/admin/production/changes/[id]`.
 *
 * THE REFERENCE'S ECR STEPPER IS THIS ROW'S REAL LIFECYCLE, NOT DECORATION:
 *   01 «تکمیل فرم مهندسی» = DRAFT (header + items still authored),
 *   02 «بررسی سرپرست و QC» = SUBMITTED (waiting on the approver's snapshot),
 *   03 «صدور Revision جدید» = decided (APPROVED or REJECTED — the badge says which).
 * A REJECTED row is shown as reached-step-with-refusal; nothing invents a "failed"
 * milestone the vocabulary does not have.
 *
 * SIX FACTS, IN THE SOURCE'S OWN ORDER: the HEADER (§1 «ثبت درخواست»), the SEARCH (§2–3
 * «جست و جو بر اساس» / «نتایج جست و جو»), the SELECTED CHANGES (§4 «اقلام انتخاب شده»), the
 * APPROVAL (§5 «وضعیت تایید مافوق»), and the read-only TIMELINE below them.
 *
 * THE BACKEND IS THE SOURCE OF TRUTH. The status shown is the row's, every action is gated
 * on that status PLUS the caller's grants, and a refusal is rendered from its TYPED code —
 * so «اقلامی جهت تغییر ثبت نشده است!» arrives as the message the server stated.
 *
 * EVERY MUTATION SECTION IS FROZEN THE MOMENT THE ROW LEAVES `DRAFT` (S10), and a
 * correction puts it straight back: there is no separate "unfreeze" to forget, because the
 * whole gate is `status === 'DRAFT'` — the same predicate the server re-checks.
 *
 * THE DERIVED TOTAL IS SHOWN, NEVER STORED. `productionBomChangeTotal` computes
 * `original + delta` for display exactly as the source's `ValueChangeScript` did, with a
 * null delta counting as `0` and no floor at zero.
 *
 * WHAT THE REFERENCE SHOWS THAT THE SCHEMA DOES NOT HAVE IS NOT FAKED: no urgency picker,
 * no CAPA reason taxonomy, no attachment store, no warehouse-stock figures, no per-part
 * cost delta — the change row stores part/type/two coefficient pairs and nothing else.
 * The «شرح کامل تغییرات» panel IS real: `notes` is a first-class header field the PATCH
 * accepts while DRAFT.
 */

const STEPS = [
  { key: 'draft', label: 'تکمیل فرم مهندسی', number: '۰۱' },
  { key: 'review', label: 'بررسی سرپرست و تایید', number: '۰۲' },
  { key: 'decided', label: 'صدور تصمیم نهایی', number: '۰۳' },
] as const;

function stepState(status: string, index: number): 'done' | 'active' | 'blocked' | 'idle' {
  if (status === 'DRAFT') return index === 0 ? 'active' : 'idle';
  if (status === 'SUBMITTED') return index === 0 ? 'done' : index === 1 ? 'active' : 'idle';
  if (status === 'REJECTED') return index < 2 ? 'done' : 'blocked';
  return 'done'; // APPROVED and any decided tail state
}

export function ProductionBomChangeDetailView({ requestId }: { requestId: string }) {
  const { isAuthenticated } = useAuth();
  const rbac = useCorePermissions(isAuthenticated);

  const enforcePermissions = !rbac.isLoading && !rbac.error;
  const canRead = !enforcePermissions || rbac.permissions.includes('production.bom.read');
  const canManage = enforcePermissions && rbac.permissions.includes('production.bom.manage');
  const canApprove = enforcePermissions && rbac.permissions.includes('production.bom.approve');

  const [change, setChange] = React.useState<ProductionBomChangeDetail | null>(null);
  const [header, setHeader] = React.useState<ProductionBom | null>(null);
  const [bomItemTotal, setBomItemTotal] = React.useState<number | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [actionError, setActionError] = React.useState<string | null>(null);
  const [isLoading, setLoading] = React.useState(true);
  const [busy, setBusy] = React.useState(false);
  const [reloadToken, setReloadToken] = React.useState(0);
  // Live invalidation: an approver's decision lands as `request.status_changed`
  // on the inbox channel; re-running `load` re-reads the authorized detail.
  const inboxVersion = useRealtimeVersion('inbox');

  // Notes panel — `notes` is a real header field the PATCH accepts while DRAFT.
  const [notesDraft, setNotesDraft] = React.useState('');

  // Search section — scoped to this request's OWN BOM, never to an arbitrary one.
  const [searchInput, setSearchInput] = React.useState('');
  const [results, setResults] = React.useState<ProductionBomItem[]>([]);
  const [isSearching, setSearching] = React.useState(false);
  const [searchError, setSearchError] = React.useState<string | null>(null);

  // The detail form: a chosen BOM item plus the type and the two deltas.
  const [picked, setPicked] = React.useState<ProductionBomItem | null>(null);
  const [editingItemId, setEditingItemId] = React.useState<string | null>(null);
  const [changeType, setChangeType] = React.useState<ProductionBomChangeType>('QUANTITY_CHANGE');
  const [drawingDelta, setDrawingDelta] = React.useState('');
  const [spareDelta, setSpareDelta] = React.useState('');

  const load = React.useCallback(async () => {
    if (!isAuthenticated || rbac.isLoading || !canRead) return;
    setLoading(true);
    setError(null);
    try {
      const detail = await fetchProductionBomChangeRequest(requestId);
      setChange(detail);
      setNotesDraft(detail.notes ?? '');
      // The BOM the request points at, for the identity card and the search scope. A 404
      // here is the request's own refusal path, already shown.
      try {
        const bom = await fetchProductionBom(detail.bomId);
        setHeader(bom);
      } catch {
        setHeader(null);
      }
      try {
        const items = await fetchProductionBomItems(detail.bomId, { page: 1, pageSize: 1 });
        setBomItemTotal(items.total);
      } catch {
        setBomItemTotal(null);
      }
    } catch (err: unknown) {
      const details = err instanceof CoreApiError ? err.details : undefined;
      setError(
        productionErrorMessage(
          productionErrorCode(details),
          productionServerMessage(details) ?? 'دریافت درخواست تغییر با خطا مواجه شد.'
        )
      );
    } finally {
      setLoading(false);
    }
  // `inboxVersion` is the RE-ARM SIGNAL, not an input: `load` reads nothing from it, but its
  // identity change is what re-issues the read when the `inbox` channel bumps. Dropping it
  // would silently stop this view refreshing after a decision, so the finding is suppressed
  // here and only here.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAuthenticated, rbac.isLoading, canRead, requestId, inboxVersion]);

  React.useEffect(() => {
    // Deferred to a microtask so the loader's own `setLoading(true)`/`setError(null)`
    // arm does not run synchronously inside the effect body
    // (`react-hooks/set-state-in-effect`); the flag cancels an unmount.
    let cancelled = false;
    void Promise.resolve().then(() => {
      if (!cancelled) void load();
    });
    return () => {
      cancelled = true;
    };
  }, [load, reloadToken]);

  const isDraft = change !== null && change.status === 'DRAFT';
  const isSubmitted = change !== null && change.status === 'SUBMITTED';
  /** Editable only while DRAFT — S10's `c_status == "0"` guard, restated once here. */
  const canEdit = isDraft && canManage;
  /** The approver on the row decides; the screen cannot tell the server who is who. */
  const mayDecide = isSubmitted && canApprove;

  const fail = (err: unknown, fallback: string) => {
    const details = err instanceof CoreApiError ? err.details : undefined;
    setActionError(
      productionErrorMessage(productionErrorCode(details), productionServerMessage(details) ?? fallback)
    );
  };

  const resetForm = () => {
    setPicked(null);
    setEditingItemId(null);
    setChangeType('QUANTITY_CHANGE');
    setDrawingDelta('');
    setSpareDelta('');
  };

  /**
   * Searches THIS REQUEST'S BOM for eligible items — server-side, through the EXISTING
   * `/production/boms/:bomId/items?search=` route. The scope is `change.bomId`, so the
   * screen cannot search a BOM it was not pointed at.
   */
  const runSearch = async (event?: React.FormEvent) => {
    event?.preventDefault();
    if (!change) return;
    setSearching(true);
    setSearchError(null);
    try {
      const page = await fetchProductionBomItems(change.bomId, {
        search: searchInput,
        page: 1,
        pageSize: PRODUCTION_DEFAULT_PAGE_SIZE,
      });
      setResults(page.items);
      if (page.items.length === 0) {
        setSearchError('قلی مناسبی با این عبارت در این BOM یافت نشد.');
      }
    } catch (err: unknown) {
      const details = err instanceof CoreApiError ? err.details : undefined;
      setSearchError(
        productionErrorMessage(
          productionErrorCode(details),
          productionServerMessage(details) ?? 'جستجو با خطا مواجه شد.'
        )
      );
      setResults([]);
    } finally {
      setSearching(false);
    }
  };

  const pick = (item: ProductionBomItem) => {
    setPicked(item);
    setEditingItemId(null);
    setActionError(null);
  };

  const startEdit = (detail: ProductionBomChangeItem) => {
    setEditingItemId(detail.id);
    setPicked(null);
    setChangeType(detail.changeType as ProductionBomChangeType);
    setDrawingDelta(
      detail.drawingCoefficientDelta === null ? '' : String(detail.drawingCoefficientDelta)
    );
    setSpareDelta(detail.spareCoefficientDelta === null ? '' : String(detail.spareCoefficientDelta));
    setActionError(null);
  };

  /** `''` → `null` ("not stated"); anything else → the parsed integer the DTO accepts. */
  const parseDelta = (value: string): number | null => {
    const trimmed = value.trim();
    if (trimmed.length === 0) return null;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : Number.NaN;
  };

  const saveDetail = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!change) return;

    if (editingItemId === null && picked === null) {
      setActionError('یک قلم از نتایج جستجو انتخاب کنید.');
      return;
    }

    setBusy(true);
    setActionError(null);
    const payload = {
      changeType,
      drawingCoefficientDelta: parseDelta(drawingDelta),
      spareCoefficientDelta: parseDelta(spareDelta),
    };
    try {
      const next =
        editingItemId === null
          ? await createProductionBomChangeItem(change.id, {
              bomItemId: picked!.id,
              changeType,
              drawingCoefficientDelta: payload.drawingCoefficientDelta,
              spareCoefficientDelta: payload.spareCoefficientDelta,
            })
          : await updateProductionBomChangeItem(change.id, editingItemId, payload);
      setChange(next);
      resetForm();
    } catch (err: unknown) {
      fail(err, 'ثبت جزئیات تغییر با خطا مواجه شد.');
    } finally {
      setBusy(false);
    }
  };

  const removeDetail = async (itemId: string) => {
    if (!change) return;
    setBusy(true);
    setActionError(null);
    try {
      await deleteProductionBomChangeItem(change.id, itemId);
      if (editingItemId === itemId) resetForm();
      await load();
    } catch (err: unknown) {
      fail(err, 'حذف جزئیات تغییر با خطا مواجه شد.');
    } finally {
      setBusy(false);
    }
  };

  const saveNotes = async () => {
    if (!change) return;
    setBusy(true);
    setActionError(null);
    try {
      setChange(
        await updateProductionBomChange(change.id, { notes: notesDraft.trim() })
      );
    } catch (err: unknown) {
      fail(err, 'ثبت شرح تغییرات با خطا مواجه شد.');
    } finally {
      setBusy(false);
    }
  };

  const run = async (action: () => Promise<ProductionBomChangeDetail>, fallback: string) => {
    setBusy(true);
    setActionError(null);
    try {
      setChange(await action());
    } catch (err: unknown) {
      fail(err, fallback);
    } finally {
      setBusy(false);
    }
  };


  if (!enforcePermissions && rbac.isLoading) return <CoreLoading lines={6} />;
  if (enforcePermissions && !canRead) {
    return (
      <CoreForbidden message="برای مشاهدهٔ درخواست تغییر BOM به مجوز production.bom.read نیاز دارید." />
    );
  }
  if (isLoading) return <CoreLoading lines={6} />;
  if (error || !change) {
    return (
      <div data-testid="production-change-detail">
        <CoreError
          message={error ?? 'درخواست تغییر مورد نظر یافت نشد.'}
          onRetry={() => setReloadToken((value) => value + 1)}
        />
      </div>
    );
  }

  const inputClass =
    'w-full rounded-xl border border-border bg-background px-3 py-2.5 text-sm text-foreground outline-none transition focus:border-ring';
  const labelClass = 'flex items-center gap-1.5 text-xs font-medium text-muted-foreground';
  const notesDirty = notesDraft.trim() !== (change.notes ?? '').trim();

  return (
    <div data-testid="production-change-detail">
      {/* Lifecycle stepper — DRAFT → SUBMITTED → decided, read off the row's status. */}
      <nav
        aria-label="مراحل چرخهٔ درخواست"
        data-testid="production-change-stepper"
        className="mb-6 flex items-center gap-2 overflow-x-auto pb-1"
      >
        {STEPS.map((step, index) => {
          const state = stepState(change.status, index);
          return (
            <React.Fragment key={step.key}>
              {index > 0 && <ArrowLeft className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />}
              <span
                className={`inline-flex shrink-0 items-center gap-2 rounded-full px-3 py-1.5 text-xs font-semibold ${
                  state === 'active'
                    ? 'bg-primary/15 text-primary ring-1 ring-primary/30'
                    : state === 'done'
                      ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-300'
                      : state === 'blocked'
                        ? 'bg-destructive/10 text-destructive'
                        : 'bg-muted text-muted-foreground'
                }`}
              >
                <span className="text-[10px]">{step.number}</span>
                {step.label}
                {state === 'done' && <Check className="h-3.5 w-3.5" aria-hidden="true" />}
              </span>
            </React.Fragment>
          );
        })}
      </nav>

      <ProductionPageHeading
        eyebrow="مهندسی ساخت و تولید • چرخهٔ عمر محصول (PLM)"
        title={change.title}
        description="درخواست تغییر اقلام، مقادیر یا مشخصات فنی یک BOM برای ممیزی فنی و تایید مافوق — تغییرات تاییدشده مستقیماً بر ساختار محصول اثر می‌گذارند."
        testId="production-change-detail-heading"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <span
              className="inline-flex items-center gap-1.5 rounded-full bg-muted px-3 py-1 text-[11px] font-semibold text-sky-600 dark:text-sky-300"
              data-testid="production-change-tracking-code"
            >
              <FileText className="h-3.5 w-3.5" aria-hidden="true" />
              کد پیگیری: <span dir="ltr">{change.id.slice(0, 8)}</span>
            </span>
            <ProductionBomStatusBadge status={change.status as ProductionBomStatus} />
            <Link
              href="/admin/production/changes"
              data-testid="production-change-back"
              className="inline-flex h-9 items-center rounded-xl border border-border px-3 text-xs font-medium text-foreground transition hover:bg-secondary"
            >
              بازگشت به فهرست
            </Link>
          </div>
        }
      />

      {actionError && (
        <div className="mb-6" data-testid="production-change-action-error">
          <CoreError message={actionError} onRetry={() => setActionError(null)} />
        </div>
      )}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <div className="flex flex-col gap-6 lg:col-span-2">
          {/* §1 — «اطلاعات پایه درخواست». Read-only, exactly as the source's request form:
              the backend accepts a PATCH of title / approver / notes only while DRAFT. */}
          <ProductionCard testId="production-change-header" className="flex flex-col gap-5">
            <div className="flex items-center justify-between border-b border-border pb-4">
              <span className="flex items-center gap-2 text-sm font-semibold text-foreground">
                <Layers className="h-4 w-4 text-primary" aria-hidden="true" />
                اطلاعات پایه درخواست
              </span>
              {!isDraft && (
                <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground">
                  <Lock className="h-3 w-3" aria-hidden="true" />
                  پس از خروج از پیش‌نویس قفل شده است
                </span>
              )}
            </div>
            <div className="grid gap-x-6 gap-y-4 sm:grid-cols-2">
              <Field label="عنوان درخواست" value={change.title} testId="production-change-title" />
              <Field
                label="شناسه BOM مرجع"
                value={
                  <Link
                    href={`/admin/production/${change.bomId}`}
                    data-testid="production-change-bom-link"
                    className="text-primary underline-offset-4 hover:underline"
                  >
                    {header?.title ?? change.bomId}
                  </Link>
                }
                testId="production-change-bom"
              />
              <Field
                label="پروژه مربوطه"
                value={change.projectRef}
                testId="production-change-project"
              />
              <Field
                label="گره درخت محصول"
                value={change.productTreeRef}
                testId="production-change-tree"
              />
              <Field
                label="درخواست‌کننده"
                value={<span dir="ltr">{change.requesterUserId}</span>}
                testId="production-change-requester"
              />
              <Field
                label="مدیر تاییدکننده ارشد"
                value={<span dir="ltr">{change.approverUserId ?? '—'}</span>}
                testId="production-change-approver"
              />
              <Field
                label="تاریخ درخواست"
                value={productionDateLabel(change.requestDate)}
                testId="production-change-date"
              />
              <div data-testid="production-change-status-field">
                <p className="text-xs text-muted-foreground">وضعیت</p>
                <div className="mt-1">
                  <ProductionBomStatusBadge status={change.status as ProductionBomStatus} />
                </div>
              </div>
              <Field
                label="نظر مدیر"
                value={productionManagerOpinionLabel(change.managerOpinion) ?? '—'}
                testId="production-change-opinion"
              />
            </div>
          </ProductionCard>

          {/* §2–§3 — «جست و جو» + «اقلام انتخاب شده» + add/edit form, all inside the
              drafting boundary: hidden entirely once the row leaves DRAFT (S10). */}
          {canEdit && (
            <ProductionCard testId="production-change-search" className="flex flex-col gap-4">
              <span className="flex items-center gap-2 border-b border-border pb-4 text-sm font-semibold text-foreground">
                <Search className="h-4 w-4 text-primary" aria-hidden="true" />
                جست و جوی اقلام BOM مرجع
              </span>

              <form onSubmit={runSearch} className="flex flex-wrap items-end gap-2">
                <div className="flex min-w-[16rem] flex-1 flex-col gap-1">
                  <label htmlFor="production-change-item-search" className={labelClass}>
                    نام قطعه
                  </label>
                  <input
                    id="production-change-item-search"
                    value={searchInput}
                    onChange={(event) => setSearchInput(event.target.value)}
                    className={inputClass}
                    placeholder="بخشی از نام قطعه…"
                  />
                </div>
                <button
                  type="submit"
                  data-testid="production-change-item-search-submit"
                  disabled={isSearching}
                  className="inline-flex h-10 items-center gap-2 rounded-xl bg-primary px-4 text-sm font-semibold text-primary-foreground transition hover:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <Search className="h-4 w-4" aria-hidden="true" />
                  جستجو
                </button>
              </form>

              {searchError && (
                <p className="text-xs text-muted-foreground" data-testid="production-change-search-note">
                  {searchError}
                </p>
              )}

              {results.length > 0 && (
                <div className="overflow-x-auto" data-testid="production-change-search-results">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b border-border text-right text-xs text-muted-foreground">
                        <th className="px-3 py-2 font-medium">نام قطعه</th>
                        <th className="px-3 py-2 font-medium">نام قطعه در صنعت</th>
                        <th className="px-3 py-2 font-medium">کد استاندارد</th>
                        <th className="px-3 py-2 font-medium">نوع قطعه</th>
                        <th className="px-3 py-2 font-medium">مشخصات</th>
                        <th className="px-3 py-2 font-medium">سازنده</th>
                        <th className="px-3 py-2 font-medium">جنس</th>
                        <th className="px-3 py-2 font-medium">واحد</th>
                        <th className="px-3 py-2 font-medium">ضریب نقشه</th>
                        <th className="px-3 py-2 font-medium">ضریب یدکی/تست</th>
                        <th className="px-3 py-2 font-medium" />
                      </tr>
                    </thead>
                    <tbody>
                      {results.map((item) => (
                        <tr
                          key={item.id}
                          data-testid="production-change-search-row"
                          className="border-b border-border/60 last:border-b-0"
                        >
                          <td className="px-3 py-2 font-medium text-foreground">{item.partName}</td>
                          <td className="px-3 py-2 text-muted-foreground">
                            {item.industryPartName ?? '—'}
                          </td>
                          <td className="px-3 py-2 text-muted-foreground" dir="ltr">
                            {item.standardPartCode ?? '—'}
                          </td>
                          <td className="px-3 py-2 text-muted-foreground">
                            {productionPartTypeLabel(item.partType)}
                          </td>
                          <td className="px-3 py-2 text-muted-foreground">
                            {item.specifications ?? '—'}
                          </td>
                          <td className="px-3 py-2 text-muted-foreground">
                            {item.manufacturer ?? '—'}
                          </td>
                          <td className="px-3 py-2 text-muted-foreground">{item.material}</td>
                          <td className="px-3 py-2 text-muted-foreground">{item.measurementUnit}</td>
                          <td className="px-3 py-2 text-muted-foreground">
                            {toPersianDigits(String(item.drawingConsumptionCoefficient))}
                          </td>
                          <td className="px-3 py-2 text-muted-foreground">
                            {toPersianDigits(String(item.spareConsumptionCoefficient))}
                          </td>
                          <td className="px-3 py-2">
                            <button
                              type="button"
                              data-testid={`production-change-pick-${item.id}`}
                              onClick={() => pick(item)}
                              className="text-xs font-medium text-primary underline-offset-4 hover:underline"
                            >
                              انتخاب
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </ProductionCard>
          )}

          {/* §4 — «اقلام و تغییرات فنی پیشنهادی». The two coefficient PAIRS plus the
              DERIVED total (display-only, the source's ValueChangeScript formula). */}
          <ProductionCard testId="production-change-items" className="flex flex-col gap-4">
            <div className="flex items-center justify-between border-b border-border pb-4">
              <span className="flex items-center gap-2 text-sm font-semibold text-foreground">
                <Layers className="h-4 w-4 text-primary" aria-hidden="true" />
                اقلام و تغییرات فنی پیشنهادی
              </span>
              <span data-testid="production-change-item-count" className="text-xs text-muted-foreground">
                {toPersianDigits(String(change.items.length))} قلم
              </span>
            </div>

            {change.items.length === 0 ? (
              <ProductionEmptyState
                message="هنوز قلمی برای تغییر انتخاب نشده است."
                testId="production-change-items-empty"
              />
            ) : (
              <>
                {/* Desktop table */}
                <div className="hidden overflow-x-auto md:block">
                  <table className="w-full text-sm" aria-busy={busy}>
                    <thead>
                      <tr className="border-b border-border text-right text-xs text-muted-foreground">
                        <th className="px-3 py-2 font-medium">قطعه فعلی</th>
                        <th className="px-3 py-2 font-medium">نوع اقدام</th>
                        <th className="px-3 py-2 font-medium">ضریب نقشه (فعلی → جدید)</th>
                        <th className="px-3 py-2 font-medium">ضریب یدکی (فعلی → جدید)</th>
                        {canEdit && <th className="px-3 py-2 text-center font-medium">عملیات</th>}
                      </tr>
                    </thead>
                    <tbody>
                      {change.items.map((item) => (
                        <tr
                          key={item.id}
                          data-testid="production-change-item-row"
                          data-change-type={item.changeType}
                          className="border-b border-border/60 last:border-b-0"
                        >
                          <td className="px-3 py-3 font-medium text-foreground">{item.partName}</td>
                          <td
                            className="px-3 py-3"
                            data-testid={`production-change-item-type-${item.id}`}
                          >
                            <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] font-semibold text-foreground">
                              {productionBomChangeTypeLabel(item.changeType)}
                            </span>
                          </td>
                          <td className="px-3 py-3">
                            <CoefficientPair
                              original={item.originalDrawingCoefficient}
                              delta={item.drawingCoefficientDelta}
                              testId={`production-change-item-total-drawing-${item.id}`}
                            />
                          </td>
                          <td className="px-3 py-3">
                            <CoefficientPair
                              original={item.originalSpareCoefficient}
                              delta={item.spareCoefficientDelta}
                              testId={`production-change-item-total-spare-${item.id}`}
                            />
                          </td>
                          {canEdit && (
                            <td className="px-3 py-3">
                              <div className="flex items-center justify-center gap-2">
                                <button
                                  type="button"
                                  data-testid={`production-change-item-edit-${item.id}`}
                                  onClick={() => startEdit(item)}
                                  aria-label={`ویرایش ${item.partName}`}
                                  className="rounded-lg p-1.5 text-muted-foreground transition hover:bg-secondary hover:text-foreground"
                                >
                                  <Pencil className="h-4 w-4" aria-hidden="true" />
                                </button>
                                <button
                                  type="button"
                                  data-testid={`production-change-item-delete-${item.id}`}
                                  disabled={busy}
                                  onClick={() => void removeDetail(item.id)}
                                  aria-label={`حذف ${item.partName}`}
                                  className="rounded-lg p-1.5 text-destructive/80 transition hover:bg-destructive/10 hover:text-destructive disabled:opacity-50"
                                >
                                  <Trash2 className="h-4 w-4" aria-hidden="true" />
                                </button>
                              </div>
                            </td>
                          )}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {/* Mobile stacked cards */}
                <div className="flex flex-col gap-3 md:hidden">
                  {change.items.map((item) => (
                    <div
                      key={item.id}
                      data-testid="production-change-item-card"
                      className="rounded-xl border border-border bg-muted/20 p-3"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <span className="font-medium text-foreground">{item.partName}</span>
                        <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] font-semibold text-foreground">
                          {productionBomChangeTypeLabel(item.changeType)}
                        </span>
                      </div>
                      <dl className="mt-2 flex flex-col gap-1 text-xs">
                        <div className="flex justify-between">
                          <dt className="text-muted-foreground">ضریب نقشه</dt>
                          <dd>
                            <CoefficientPair
                              original={item.originalDrawingCoefficient}
                              delta={item.drawingCoefficientDelta}
                            />
                          </dd>
                        </div>
                        <div className="flex justify-between">
                          <dt className="text-muted-foreground">ضریب یدکی</dt>
                          <dd>
                            <CoefficientPair
                              original={item.originalSpareCoefficient}
                              delta={item.spareCoefficientDelta}
                            />
                          </dd>
                        </div>
                      </dl>
                      {canEdit && (
                        <div className="mt-2 flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => startEdit(item)}
                            className="text-xs font-medium text-foreground underline underline-offset-4"
                          >
                            ویرایش
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void removeDetail(item.id)}
                            className="text-xs font-medium text-destructive underline underline-offset-4 disabled:opacity-50"
                          >
                            حذف
                          </button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </>
            )}
          </ProductionCard>

          {/* §4 continued — the ADD/EDIT form. The two deltas are the ONLY numeric inputs,
              `step="1"` mirroring the legacy NumberTextBox; the server re-asserts the rule. */}
          {canEdit && (
            <ProductionCard testId="production-change-detail-form" className="flex flex-col gap-4">
              <div className="flex items-center justify-between border-b border-border pb-4">
                <span className="flex items-center gap-2 text-sm font-semibold text-foreground">
                  <Plus className="h-4 w-4 text-primary" aria-hidden="true" />
                  {editingItemId === null ? 'افزودن ردیف قلم جدید' : 'ویرایش قلم درخواست'}
                </span>
              </div>

              <p
                className="text-xs text-muted-foreground"
                data-testid="production-change-form-target"
              >
                {editingItemId === null
                  ? picked
                    ? `قلم انتخاب‌شده: ${picked.partName}`
                    : 'برای افزودن، ابتدا از نتایج جستجو یک قلم انتخاب کنید.'
                  : 'مقادیر این قلم در حال ویرایش است.'}
              </p>

              <form onSubmit={saveDetail} className="grid gap-4 sm:grid-cols-2">
                <fieldset className="flex flex-col gap-2 sm:col-span-2">
                  <legend className={`mb-1 ${labelClass}`}>نوع اقدام *</legend>
                  <div className="flex flex-wrap items-center gap-4">
                    {PRODUCTION_BOM_CHANGE_TYPES.map((type) => (
                      <label key={type} className="flex items-center gap-2 text-sm text-foreground">
                        <input
                          type="radio"
                          name="changeType"
                          value={type}
                          data-testid={`production-change-type-${type}`}
                          checked={changeType === type}
                          onChange={() => setChangeType(type)}
                        />
                        {productionBomChangeTypeLabel(type)}
                      </label>
                    ))}
                  </div>
                </fieldset>

                <div className="flex flex-col gap-1">
                  <label htmlFor="production-change-drawing" className={labelClass}>
                    افزایش/کاهش ضریب مصرف (در نقشه)
                  </label>
                  <input
                    id="production-change-drawing"
                    type="number"
                    step="1"
                    value={drawingDelta}
                    onChange={(event) => setDrawingDelta(event.target.value)}
                    dir="ltr"
                    disabled={changeType !== 'QUANTITY_CHANGE'}
                    className={inputClass}
                  />
                </div>

                <div className="flex flex-col gap-1">
                  <label htmlFor="production-change-spare" className={labelClass}>
                    افزایش/کاهش ضریب مصرف (یدکی/تست)
                  </label>
                  <input
                    id="production-change-spare"
                    type="number"
                    step="1"
                    value={spareDelta}
                    onChange={(event) => setSpareDelta(event.target.value)}
                    dir="ltr"
                    disabled={changeType !== 'QUANTITY_CHANGE'}
                    className={inputClass}
                  />
                </div>

                <p className="text-xs text-muted-foreground sm:col-span-2">
                  برای نوع «تغییر موجودی» حداقل یکی از دو مقدار بالا باید وارد شود؛ برای «غیر فعال
                  سازی» هیچ‌کدام لازم نیست.
                </p>

                <div className="flex flex-wrap items-center gap-2 sm:col-span-2">
                  <button
                    type="submit"
                    data-testid="production-change-detail-submit"
                    disabled={busy}
                    className="inline-flex h-10 items-center rounded-xl bg-primary px-4 text-sm font-semibold text-primary-foreground transition hover:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {editingItemId === null ? 'ثبت' : 'ذخیرهٔ تغییر'}
                  </button>
                  <button
                    type="button"
                    data-testid="production-change-detail-reset"
                    onClick={resetForm}
                    className="inline-flex h-10 items-center rounded-xl border border-border px-4 text-sm font-medium text-foreground transition hover:bg-secondary"
                  >
                    پاک‌کردن فرم
                  </button>
                </div>
              </form>
            </ProductionCard>
          )}

          {/* «شرح کامل تغییرات» — `notes` is a real header field: editable while DRAFT,
              read-only after. */}
          <ProductionCard testId="production-change-notes-card" className="flex flex-col gap-4">
            <span className="flex items-center gap-2 border-b border-border pb-4 text-sm font-semibold text-foreground">
              <FileText className="h-4 w-4 text-primary" aria-hidden="true" />
              شرح تغییرات و دلایل فنی
            </span>
            {canEdit ? (
              <>
                <textarea
                  value={notesDraft}
                  onChange={(event) => setNotesDraft(event.target.value)}
                  rows={4}
                  maxLength={2000}
                  placeholder="شرح کامل تغییرات، دلایل فنی و مستندات پشتیبان…"
                  data-testid="production-change-notes"
                  className={inputClass}
                />
                <div className="flex items-center justify-between">
                  <span className="text-[11px] text-muted-foreground">
                    {toPersianDigits(String(notesDraft.length))} کاراکتر درج شده
                  </span>
                  <button
                    type="button"
                    data-testid="production-change-notes-save"
                    disabled={busy || !notesDirty}
                    onClick={() => void saveNotes()}
                    className="inline-flex h-9 items-center rounded-xl border border-border px-4 text-xs font-semibold text-foreground transition hover:bg-secondary disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    ذخیره شرح
                  </button>
                </div>
              </>
            ) : (
              <p className="text-sm text-muted-foreground" data-testid="production-change-notes">
                {change.notes ?? 'شرحی ثبت نشده است.'}
              </p>
            )}
          </ProductionCard>
        </div>

        {/* Side rail — identity + approval, real fields only. */}
        <div className="flex flex-col gap-6">
          {/* «شناسنامه BOM جاری» — every figure is a stored or counted fact. */}
          <ProductionCard testId="production-change-bom-identity" className="flex flex-col gap-3">
            <span className="flex items-center gap-2 border-b border-border pb-3 text-sm font-semibold text-foreground">
              <Layers className="h-4 w-4 text-primary" aria-hidden="true" />
              شناسنامه BOM جاری
            </span>
            <dl className="flex flex-col gap-2 text-xs">
              <div className="flex items-center justify-between gap-2">
                <dt className="text-muted-foreground">عنوان</dt>
                <dd className="max-w-[65%] truncate text-foreground">
                  {header?.title ?? '—'}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-2">
                <dt className="text-muted-foreground">وضعیت BOM</dt>
                <dd>
                  {header ? (
                    <ProductionBomStatusBadge status={header.status as ProductionBomStatus} />
                  ) : (
                    '—'
                  )}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-2">
                <dt className="text-muted-foreground">تعداد اقلام درخت</dt>
                <dd className="text-foreground">
                  {bomItemTotal === null ? '—' : `${toPersianDigits(String(bomItemTotal))} قلم`}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-2">
                <dt className="text-muted-foreground">پروژه</dt>
                <dd className="text-foreground" dir="ltr">{change.projectRef}</dd>
              </div>
              <div className="flex items-center justify-between gap-2">
                <dt className="text-muted-foreground">گره درخت</dt>
                <dd className="text-foreground" dir="ltr">{change.productTreeRef}</dd>
              </div>
            </dl>
            <p className="flex items-start gap-1.5 text-[11px] text-muted-foreground">
              <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-500" aria-hidden="true" />
              تغییرات تاییدشده از مسیر چرخهٔ ممیزی فنی اعمال می‌شوند.
            </p>
          </ProductionCard>

          {/* §5 — «وضعیت تایید مافوق». READ-ONLY state; the three decision acts only for a
              `production.bom.approve` holder on a SUBMITTED row. */}
          <ProductionCard testId="production-change-approval" className="flex flex-col gap-3">
            <span className="flex items-center gap-2 border-b border-border pb-3 text-sm font-semibold text-foreground">
              <UserCheck className="h-4 w-4 text-primary" aria-hidden="true" />
              وضعیت تایید مافوق
            </span>
            <p
              className="text-sm text-muted-foreground"
              data-testid="production-change-approval-state"
            >
              {productionBomStatusLabel(change.status as ProductionBomStatus)}
              {change.managerOpinion
                ? ` — ${productionManagerOpinionLabel(change.managerOpinion)}`
                : ' — هنوز نظری ثبت نشده است.'}
            </p>
            {change.decidedAt && (
              <p
                className="text-xs text-muted-foreground"
                data-testid="production-change-decided-at"
              >
                تاریخ تصمیم: {productionDateLabel(change.decidedAt)}
              </p>
            )}

            {mayDecide && (
              <div className="flex flex-col gap-2 pt-1">
                <button
                  type="button"
                  data-testid="production-change-approve"
                  disabled={busy}
                  onClick={() =>
                    run(
                      () => decideProductionBomChange(change.id, 'approve'),
                      'ثبت تایید با خطا مواجه شد.'
                    )
                  }
                  className="inline-flex h-10 items-center justify-center gap-2 rounded-xl bg-emerald-600 px-4 text-sm font-semibold text-white transition hover:bg-emerald-600/90 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <Check className="h-4 w-4" aria-hidden="true" />
                  تایید نهایی
                </button>
                <div className="flex gap-2">
                  <button
                    type="button"
                    data-testid="production-change-correction"
                    disabled={busy}
                    onClick={() =>
                      run(
                        () => decideProductionBomChange(change.id, 'request-correction'),
                        'ثبت درخواست اصلاح با خطا مواجه شد.'
                      )
                    }
                    className="inline-flex h-9 flex-1 items-center justify-center rounded-xl border border-border px-3 text-xs font-medium text-foreground transition hover:bg-secondary disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    نیاز به اصلاح
                  </button>
                  <button
                    type="button"
                    data-testid="production-change-reject"
                    disabled={busy}
                    onClick={() =>
                      run(
                        () => decideProductionBomChange(change.id, 'reject'),
                        'ثبت رد با خطا مواجه شد.'
                      )
                    }
                    className="inline-flex h-9 flex-1 items-center justify-center rounded-xl border border-destructive/40 px-3 text-xs font-medium text-destructive transition hover:bg-destructive/10 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    رد درخواست
                  </button>
                </div>
              </div>
            )}

            <p
              className="text-[11px] text-muted-foreground"
              data-testid="production-change-apply-note"
            >
              تایید این درخواست فقط تصمیم را ثبت می‌کند؛ اعمال خودکار تغییر روی اقلام BOM تا تعیین
              قرارداد پیاده‌سازی نشده است.
            </p>
          </ProductionCard>

          {canRead && <ProductionBomChangeTimeline requestId={change.id} />}
        </div>
      </div>

      {/* Action bar — the draft boundary's footer. */}
      {isDraft && canManage && (
        <div className="mt-6 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card p-4 shadow-sm">
          <Link
            href="/admin/production/changes"
            className="inline-flex h-10 items-center rounded-xl px-4 text-sm font-medium text-muted-foreground transition hover:bg-secondary hover:text-foreground"
          >
            انصراف
          </Link>
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[11px] text-muted-foreground">
              {change.items.length === 0
                ? 'برای ارسال دست‌کم یک قلم لازم است'
                : 'آماده ارسال برای ممیزی فنی'}
            </span>
            <button
              type="button"
              data-testid="production-change-submit"
              disabled={busy}
              onClick={() =>
                run(() => submitProductionBomChange(change.id), 'ارسال درخواست با خطا مواجه شد.')
              }
              className="inline-flex h-10 items-center gap-2 rounded-xl bg-primary px-5 text-sm font-semibold text-primary-foreground shadow-md transition hover:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Send className="h-4 w-4" aria-hidden="true" />
              ثبت و ارسال درخواست تغییر
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * One coefficient pair as «current → delta → total» — the reference's change column.
 * The total is `original + delta` with a null delta counting as `0`; the stored row
 * carries only the pairs and nothing is written back.
 */
function CoefficientPair({
  original,
  delta,
  testId,
}: {
  original: number;
  delta: number | null;
  testId?: string;
}) {
  const total = productionBomChangeTotal(original, delta);
  return (
    <span className="inline-flex items-center gap-1.5 text-xs" data-testid={testId}>
      <span className="text-muted-foreground">{toPersianDigits(String(original))}</span>
      <ArrowLeft className="h-3 w-3 text-muted-foreground" aria-hidden="true" />
      <span className={delta === null || delta === 0 ? 'text-muted-foreground' : 'font-semibold text-primary'}>
        {toPersianDigits(String(total))}
      </span>
      {delta !== null && delta !== 0 && (
        <span className={`rounded px-1 text-[10px] ${delta > 0 ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-300' : 'bg-destructive/10 text-destructive'}`}>
          {delta > 0 ? '+' : ''}
          {toPersianDigits(String(delta))}
        </span>
      )}
    </span>
  );
}

/** A read-only header cell: a label and its value, with a test id for QA selectors. */
function Field({
  label,
  value,
  testId,
}: {
  label: string;
  value: React.ReactNode;
  testId: string;
}) {
  return (
    <div data-testid={testId}>
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="mt-1 text-sm text-foreground">{value}</p>
    </div>
  );
}
