'use client';

import * as React from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  Boxes,
  GitBranch,
  Info,
  Layers,
  Lock,
  Save,
  Send,
  ShieldCheck,
  UserCheck,
} from 'lucide-react';

import { CoreError, CoreForbidden, CoreLoading } from '@/components/core/CoreStates';
import { CoreSelect } from '@/components/core/CoreSelect';
import { useCorePermissions } from '@/components/core/useCorePermissions';
import { useAuth } from '@/components/providers/AuthProvider';
import { CoreApiError } from '@/lib/core-http';
import {
  DIRECTORY_MAX_PAGE_SIZE,
  directoryFullName,
  fetchDirectory,
  type DirectoryMember,
} from '@/lib/directory-api';
import {
  createProductionBom,
  fetchProductionBom,
  fetchProductionBomItems,
  fetchProductionBomSummary,
  updateProductionBom,
  type ProductionBom,
} from '@/lib/production-api';
import {
  productionErrorCode,
  productionErrorMessage,
  productionServerMessage,
} from '@/lib/production-labels';
import { ProductionCard, ProductionPageHeading } from './production-ui';

/**
 * Phase PRODUCTION-BOM (Stitch Aria Industrial Core redesign): the BOM author form —
 * `/admin/production/new` (create) and `/admin/production/[id]/edit` (edit while DRAFT).
 *
 * ONE FORM, TWO MODES, AND THE MODE IS THE ROUTE. `editBomId` decides POST vs PATCH; there
 * is no hidden "is edit" flag a caller could set on a create request. In edit mode the row
 * is read through the real route first, so the form always shows what is STORED rather than
 * what a caller passed in a query string.
 *
 * EVERY CHOICE FIELD IS FED BY THE SERVER. The project and product-tree selects list only
 * the DISTINCT refs the tenant actually stores (`GET /production/boms/summary`), with an
 * explicit "new value" escape hatch because the schema treats both as opaque VARCHARs. The
 * approver select lists real directory members (`GET /users/directory`) when the caller
 * holds `admin.users.read`, and degrades to the opaque-id input when it does not — the
 * server still verifies membership and rejects self-approval, so neither control is a
 * workaround. The requester is the SESSION user, shown locked: no impersonation input.
 *
 * WHAT THE REFERENCE SHOWS THAT THE SCHEMA DOES NOT HAVE IS NOT FAKED. There is no version
 * field, no priority radio, no auto-substitution toggle, no attachment store and no
 * pre-creation item grid — items attach to a persisted header (`/items` routes on the
 * detail screen, and SUBMIT requires at least one). Those controls are therefore absent,
 * and the «ایجاد و افزودن اقلام» action exists precisely because lines are authored on the
 * detail page after the header exists.
 *
 * `standardPartCode` IS NOT ON THIS FORM. The header has no such field, and the ITEM's
 * deferred code is not an input anywhere: offering one would be the fake generation button
 * the Product Tree decision explicitly forbids.
 *
 * THE APPROVER IS EDITABLE WHILE DRAFT. M-5b takes the snapshot at SUBMIT, so while the row
 * is a DRAFT the approver may still be re-chosen; after submit this form is unreachable for
 * editing (the detail screen hides the action).
 */
const CUSTOM_REF_VALUE = '__custom__';

export function ProductionBomFormView({ editBomId }: { editBomId: string | null }) {
  const router = useRouter();
  const { isAuthenticated, user } = useAuth();
  const rbac = useCorePermissions(isAuthenticated);

  const enforcePermissions = !rbac.isLoading && !rbac.error;
  const canManage = !enforcePermissions || rbac.permissions.includes('production.bom.manage');
  const canReadDirectory = rbac.permissions.includes('admin.users.read');

  const isEdit = editBomId !== null;
  const sessionRequesterId = user?.userId ?? user?.sub ?? '';

  const [title, setTitle] = React.useState('');
  const [projectRef, setProjectRef] = React.useState('');
  const [productTreeRef, setProductTreeRef] = React.useState('');
  const [requesterUserId, setRequesterUserId] = React.useState('');
  const [approverUserId, setApproverUserId] = React.useState('');
  const [comments, setComments] = React.useState('');

  const [projectMode, setProjectMode] = React.useState<'select' | 'custom'>('select');
  const [treeMode, setTreeMode] = React.useState<'select' | 'custom'>('select');
  const [projectOptions, setProjectOptions] = React.useState<string[]>([]);
  const [treeOptions, setTreeOptions] = React.useState<string[]>([]);
  const [members, setMembers] = React.useState<DirectoryMember[] | null>(null);

  const [existing, setExisting] = React.useState<ProductionBom | null>(null);
  const [itemTotal, setItemTotal] = React.useState<number | null>(null);
  const [isLoading, setLoading] = React.useState(isEdit);
  const [isSaving, setSaving] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  // Which footer action invoked the submit — set by the button click, read by onSubmit.

  // The seed read used to arm in its effect body; the arm now rides a
  // render-time key adjustment mirroring the effect's exact dependency list.
  // prev starts as `null` so the first settled key (mount or grant arrival)
  // is detected. The create route is a no-op: its effect early-returned.
  const seedReadKey = `${isEdit ? 1 : 0}|${editBomId ?? ''}|${isAuthenticated ? 1 : 0}|${
    rbac.isLoading ? 1 : 0
  }|${canManage ? 1 : 0}`;
  const [prevSeedReadKey, setPrevSeedReadKey] = React.useState<string | null>(null);
  if (prevSeedReadKey !== seedReadKey) {
    setPrevSeedReadKey(seedReadKey);
    if (isEdit) {
      setLoading(true);
      setError(null);
    }
  }

  React.useEffect(() => {
    if (!isEdit || !isAuthenticated || rbac.isLoading || !canManage) return;

    let active = true;

    fetchProductionBom(editBomId as string)
      .then((bom) => {
        if (!active) return;
        setExisting(bom);
        setTitle(bom.title);
        setProjectRef(bom.projectRef);
        setProductTreeRef(bom.productTreeRef);
        setRequesterUserId(bom.requesterUserId);
        setApproverUserId(bom.approverUserId ?? '');
        setComments(bom.comments ?? '');
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : 'دریافت اطلاعات با خطا مواجه شد.');
        setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [isEdit, editBomId, isAuthenticated, rbac.isLoading, canManage]);

  // In edit mode the items card shows the REAL stored line count (one bounded read —
  // pageSize 1 is enough because only `total` is rendered).
  React.useEffect(() => {
    if (!isEdit || !existing || !isAuthenticated) return;
    let active = true;
    fetchProductionBomItems(existing.id, { page: 1, pageSize: 1 })
      .then((page) => {
        if (active) setItemTotal(page.total);
      })
      .catch(() => {
        if (active) setItemTotal(null);
      });
    return () => {
      active = false;
    };
  }, [isEdit, existing, isAuthenticated]);

  // The requester IS the session identity on create — seeded once auth resolves, never
  // editable. Render-time adjustment (the same pattern as the seed read above) keeps the
  // write out of an effect; edit mode keeps whatever the stored row says.
  const requesterSeedKey = `${isEdit ? 1 : 0}|${sessionRequesterId}`;
  const [prevRequesterSeedKey, setPrevRequesterSeedKey] = React.useState<string | null>(null);
  if (prevRequesterSeedKey !== requesterSeedKey) {
    setPrevRequesterSeedKey(requesterSeedKey);
    if (!isEdit && sessionRequesterId && !requesterUserId) {
      setRequesterUserId(sessionRequesterId);
    }
  }

  // Option sources: distinct refs the tenant stores (summary) and real directory members
  // for the approver select. A failed read only narrows the UI to the free-text fallback;
  // it never fabricates options and never blocks the form.
  React.useEffect(() => {
    if (!isAuthenticated || rbac.isLoading || !canManage) return;
    let active = true;
    fetchProductionBomSummary()
      .then((summary) => {
        if (!active) return;
        setProjectOptions(summary.projectRefs);
        setTreeOptions(summary.productTreeRefs ?? []);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [isAuthenticated, rbac.isLoading, canManage]);

  React.useEffect(() => {
    if (!isAuthenticated || rbac.isLoading || !canManage || !canReadDirectory) return;
    let active = true;
    fetchDirectory({ limit: DIRECTORY_MAX_PAGE_SIZE })
      .then((page) => {
        if (active) setMembers(page.items);
      })
      .catch(() => {
        if (active) setMembers(null);
      });
    return () => {
      active = false;
    };
  }, [isAuthenticated, rbac.isLoading, canManage, canReadDirectory]);

  const doSubmit = async () => {
    setSaving(true);
    setError(null);

    try {
      if (isEdit && existing) {
        const updated = await updateProductionBom(existing.id, {
          title: title.trim(),
          projectRef: projectRef.trim(),
          productTreeRef: productTreeRef.trim(),
          approverUserId: approverUserId.trim(),
          comments: comments.trim(),
        });
        router.push(`/admin/production/${updated.id}`);
        return;
      }

      const created = await createProductionBom({
        title: title.trim(),
        projectRef: projectRef.trim(),
        productTreeRef: productTreeRef.trim(),
        requesterUserId: requesterUserId.trim(),
        approverUserId: approverUserId.trim(),
        ...(comments.trim().length > 0 ? { comments: comments.trim() } : {}),
      });
      // «ایجاد و افزودن اقلام» lands on the detail screen, whose items grid and dialog are
      // the real authoring surface — the header must persist before a line can attach.
      router.push(`/admin/production/${created.id}`);
    } catch (err: unknown) {
      const details = err instanceof CoreApiError ? err.details : undefined;
      setError(
        productionErrorMessage(
          productionErrorCode(details),
          productionServerMessage(details) ??
            (err instanceof Error ? err.message : undefined)
        )
      );
      setSaving(false);
    }
  };

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    void doSubmit();
  };

  if (rbac.isLoading) return <CoreLoading lines={5} />;

  if (!canManage) {
    return (
      <CoreForbidden message="برای ثبت یا ویرایش BOM به مجوز production.bom.manage نیاز دارید." />
    );
  }

  if (isEdit && isLoading) return <CoreLoading lines={6} />;

  if (isEdit && existing && existing.status !== 'DRAFT') {
    return (
      <div data-testid="production-bom-form-locked">
        <CoreForbidden message="این BOM دیگر پیش‌نویس نیست و قابل ویرایش نمی‌باشد." />
        <div className="mt-4">
          <Link
            href={`/admin/production/${existing.id}`}
            className="text-sm text-foreground underline underline-offset-4"
          >
            بازگشت به BOM
          </Link>
        </div>
      </div>
    );
  }

  const inputClass =
    'h-11 w-full rounded-xl border border-border bg-background px-3 text-sm text-foreground outline-none transition focus:border-ring';
  const selectTriggerClass = `flex w-full items-center justify-between gap-2 ${inputClass}`;
  const labelClass = 'flex items-center gap-1.5 text-xs font-medium text-muted-foreground';

  const selfApproval =
    requesterUserId.trim().length > 0 && requesterUserId.trim() === approverUserId.trim();

  const memberLabel = (member: DirectoryMember) =>
    `${directoryFullName(member) ?? member.email} — ${member.id}`;

  return (
    <div data-testid="production-bom-form">
      <ProductionPageHeading
        title={isEdit ? 'ویرایش BOM' : 'ایجاد BOM جدید'}
        description={
          isEdit
            ? 'ویرایش مشخصات سرصفحه تا زمانی که در وضعیت پیش‌نویس است'
            : 'تعریف فهرست مواد، قطعات و ساختار شکست محصول برای پروژه‌های مهندسی و خطوط تولید'
        }
        testId="production-bom-form-heading"
        actions={
          <div className="flex items-center gap-2">
            <span className="rounded-full bg-muted px-3 py-1 text-[11px] font-semibold text-muted-foreground">
              {isEdit && existing ? existing.status : 'DRAFT'}
            </span>
            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/10 px-3 py-1 text-[11px] font-semibold text-emerald-600 dark:text-emerald-300">
              <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
              اعتبارسنجی سمت سرور فعال
            </span>
          </div>
        }
      />

      {error && (
        <div className="mb-6" data-testid="production-bom-form-error">
          <CoreError message={error} />
        </div>
      )}

      <form onSubmit={submit}>
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
          <div className="flex flex-col gap-6 lg:col-span-2">
            {/* SEC-01 — مشخصات پایه و شناسنامه */}
            <ProductionCard testId="production-bom-form-card" className="flex flex-col gap-5">
              <div className="flex items-center justify-between border-b border-border pb-4">
                <span className="flex items-center gap-2 text-sm font-semibold text-foreground">
                  <Layers className="h-4 w-4 text-primary" aria-hidden="true" />
                  مشخصات پایه و شناسنامه BOM
                </span>
                <span className="text-[11px] text-muted-foreground">SEC-01 / SPEC</span>
              </div>

              <div className="flex flex-col gap-1">
                <label htmlFor="production-title" className={labelClass}>
                  عنوان ساختار مواد <span className="text-destructive">*</span>
                  <span className="ms-auto text-[10px] text-muted-foreground">
                    حداکثر ۲۰۰ کاراکتر
                  </span>
                </label>
                <input
                  id="production-title"
                  name="title"
                  value={title}
                  onChange={(event) => setTitle(event.target.value)}
                  required
                  maxLength={200}
                  className={inputClass}
                />
                <p className="text-[11px] text-muted-foreground">
                  نام رسمی و استاندارد تجهیز جهت دسته‌بندی در کاتالوگ انبار و خطوط مونتاژ.
                </p>
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div className="flex flex-col gap-1">
                  <label id="production-project-label" htmlFor="production-project" className={labelClass}>
                    <Layers className="h-3.5 w-3.5" aria-hidden="true" />
                    پروژه مربوطه <span className="text-destructive">*</span>
                  </label>
                  {projectMode === 'select' && projectOptions.length > 0 ? (
                    <CoreSelect
                      id="production-project"
                      ariaLabelledBy="production-project-label"

                name="projectRef"
                      value={projectRef}
                      onChange={(next) => {
                        if (next === CUSTOM_REF_VALUE) {
                          setProjectMode('custom');
                          setProjectRef('');
                          return;
                        }
                        setProjectRef(next);
                      }}
                      placeholder="انتخاب پروژه فعال…"
                      options={[
                        ...projectOptions.map((ref) => ({ value: ref, label: ref })),
                        ...(projectRef && !projectOptions.includes(projectRef)
                          ? [{ value: projectRef, label: projectRef }]
                          : []),
                        { value: CUSTOM_REF_VALUE, label: 'پروژه جدید (ورود دستی)…' },
                      ]}
                      triggerClassName={selectTriggerClass}
                    />
                  ) : (
                    <input
                      id="production-project"
                      name="projectRef"
                      value={projectRef}
                      onChange={(event) => setProjectRef(event.target.value)}
                      required
                      maxLength={128}
                      dir="ltr"
                      placeholder="proj-…"
                      className={inputClass}
                    />
                  )}
                  <p className="flex items-center gap-1 text-[11px] text-muted-foreground">
                    <Info className="h-3 w-3" aria-hidden="true" />
                    کد پروژه در صورت تایید قفل خواهد شد.
                  </p>
                </div>

                <div className="flex flex-col gap-1">
                  <label id="production-tree-label" htmlFor="production-tree" className={labelClass}>
                    <GitBranch className="h-3.5 w-3.5" aria-hidden="true" />
                    گره درخت محصول (WBS) <span className="text-destructive">*</span>
                  </label>
                  {treeMode === 'select' && treeOptions.length > 0 ? (
                    <CoreSelect
                      id="production-tree"
                      ariaLabelledBy="production-tree-label"

                name="productTreeRef"
                      value={productTreeRef}
                      onChange={(next) => {
                        if (next === CUSTOM_REF_VALUE) {
                          setTreeMode('custom');
                          setProductTreeRef('');
                          return;
                        }
                        setProductTreeRef(next);
                      }}
                      placeholder="انتخاب شاخه یا زیرمجموعه…"
                      options={[
                        ...treeOptions.map((ref) => ({ value: ref, label: ref })),
                        ...(productTreeRef && !treeOptions.includes(productTreeRef)
                          ? [{ value: productTreeRef, label: productTreeRef }]
                          : []),
                        { value: CUSTOM_REF_VALUE, label: 'گره جدید (ورود دستی)…' },
                      ]}
                      triggerClassName={selectTriggerClass}
                    />
                  ) : (
                    <input
                      id="production-tree"
                      name="productTreeRef"
                      value={productTreeRef}
                      onChange={(event) => setProductTreeRef(event.target.value)}
                      required
                      maxLength={128}
                      dir="ltr"
                      placeholder="tree-…"
                      className={inputClass}
                    />
                  )}
                  <p className="text-[11px] text-muted-foreground">
                    شاخه دقیق قرارگیری قطعه در کاتالوگ محصول پایانی.
                  </p>
                </div>

                {!isEdit && (
                  <div className="flex flex-col gap-1">
                    <label htmlFor="production-requester" className={labelClass}>
                      <UserCheck className="h-3.5 w-3.5" aria-hidden="true" />
                      درخواست‌کننده (کاربر ثبت‌کننده) <span className="text-destructive">*</span>
                    </label>
                    <div className="relative">
                      <input
                        id="production-requester"
                        name="requesterUserId"
                        value={requesterUserId}
                        readOnly
                        required
                        dir="ltr"
                        className={`${inputClass} bg-muted/50 pl-9`}
                        data-testid="production-requester-locked"
                      />
                      <Lock
                        className="pointer-events-none absolute end-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
                        aria-hidden="true"
                      />
                    </div>
                    <p className="text-[11px] text-muted-foreground">
                      ثبت با هویت کاربر فعال سیستم به‌طور خودکار انجام می‌پذیرد.
                    </p>
                  </div>
                )}

                <div className="flex flex-col gap-1">
                  <label id="production-approver-label" htmlFor="production-approver" className={labelClass}>
                    <UserCheck className="h-3.5 w-3.5" aria-hidden="true" />
                    مدیر تاییدکننده نهایی <span className="text-destructive">*</span>
                  </label>
                  {members !== null ? (
                    <CoreSelect
                      id="production-approver"
                      ariaLabelledBy="production-approver-label"

                name="approverUserId"
                      value={approverUserId}
                      onChange={setApproverUserId}
                      placeholder="انتخاب مدیر ذی‌صلاح تایید…"
                      options={[
                        ...members.map((member) => ({
                          value: member.id,
                          label: memberLabel(member),
                        })),
                        ...(approverUserId &&
                        !members.some((member) => member.id === approverUserId)
                          ? [{ value: approverUserId, label: approverUserId }]
                          : []),
                      ]}
                      triggerClassName={selectTriggerClass}
                    />
                  ) : (
                    <input
                      id="production-approver"
                      name="approverUserId"
                      value={approverUserId}
                      onChange={(event) => setApproverUserId(event.target.value)}
                      required
                      maxLength={64}
                      dir="ltr"
                      className={inputClass}
                    />
                  )}
                  <p className="text-[11px] text-muted-foreground">
                    درخواست پس از ارسال، مستقیماً وارد کارتابل تایید ایشان خواهد شد.
                  </p>
                  {selfApproval && (
                    <p
                      className="text-[11px] font-medium text-amber-600 dark:text-amber-300"
                      data-testid="production-bom-form-self-approval"
                    >
                      تاییدکننده نمی‌تواند خودِ درخواست‌کننده باشد.
                    </p>
                  )}
                </div>
              </div>

              <div className="flex flex-col gap-1">
                <label htmlFor="production-comments" className={labelClass}>
                  توضیحات تکمیلی و الزامات مونتاژ
                  <span className="ms-auto text-[10px] text-muted-foreground">اختیاری</span>
                </label>
                <textarea
                  id="production-comments"
                  name="comments"
                  value={comments}
                  onChange={(event) => setComments(event.target.value)}
                  rows={3}
                  maxLength={2000}
                  className="w-full rounded-xl border border-border bg-background px-3 py-2 text-sm text-foreground outline-none transition focus:border-ring"
                />
              </div>
            </ProductionCard>

            {/* فهرست اقلام — items attach to a persisted header, never to a draft-in-memory */}
            <ProductionCard testId="production-bom-form-items" className="flex flex-col gap-4">
              <div className="flex items-center justify-between border-b border-border pb-4">
                <span className="flex items-center gap-2 text-sm font-semibold text-foreground">
                  <Boxes className="h-4 w-4 text-primary" aria-hidden="true" />
                  فهرست اقلام و قطعات (BOM Lines)
                </span>
              </div>
              {isEdit && existing ? (
                <p className="text-sm text-muted-foreground">
                  تعداد کل اقلام پیکربندی‌شده:{' '}
                  <span className="font-semibold text-foreground">
                    {itemTotal === null ? '—' : `${itemTotal} ردیف`}
                  </span>{' '}
                  — اقلام را از{' '}
                  <Link
                    href={`/admin/production/${existing.id}`}
                    className="text-primary underline-offset-4 hover:underline"
                  >
                    صفحهٔ جزئیات BOM
                  </Link>{' '}
                  مدیریت کنید.
                </p>
              ) : (
                <p className="text-sm text-muted-foreground">
                  اقلام پس از ثبت سرصفحه به BOM اضافه می‌شوند — صفحهٔ جزئیات، گرید اقلام و
                  دیالوگ «افزودن قطعه» را ارائه می‌دهد. ارسال برای تایید دست‌کم به یک قلم
                  نیاز دارد.
                </p>
              )}
            </ProductionCard>
          </div>

          {/* Side rail — lifecycle facts only; the reference's version/priority/attachment
              controls name fields the schema does not store, so nothing is fabricated. */}
          <div className="flex flex-col gap-6">
            <ProductionCard
              testId="production-bom-form-lifecycle"
              className="flex flex-col gap-3"
            >
              <span className="flex items-center gap-2 border-b border-border pb-3 text-sm font-semibold text-foreground">
                <ShieldCheck className="h-4 w-4 text-primary" aria-hidden="true" />
                چرخهٔ وضعیت و تایید
              </span>
              <dl className="flex flex-col gap-2 text-xs">
                <div className="flex items-center justify-between">
                  <dt className="text-muted-foreground">وضعیت فعلی</dt>
                  <dd className="rounded-full bg-muted px-2 py-0.5 font-semibold text-foreground">
                    {isEdit && existing ? existing.status : 'DRAFT'}
                  </dd>
                </div>
                <div className="flex items-center justify-between">
                  <dt className="text-muted-foreground">درخواست‌کننده</dt>
                  <dd className="max-w-[60%] truncate text-foreground" dir="ltr">
                    {requesterUserId || '—'}
                  </dd>
                </div>
                <div className="flex items-center justify-between">
                  <dt className="text-muted-foreground">تاییدکننده</dt>
                  <dd className="max-w-[60%] truncate text-foreground" dir="ltr">
                    {approverUserId || '—'}
                  </dd>
                </div>
              </dl>
              <p className="flex items-start gap-1.5 text-[11px] text-muted-foreground">
                <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                پس از ارسال برای تایید، سرصفحه قفل می‌شود و هر تغییری فقط از مسیر درخواست
                دگرگونی (ECN) انجام می‌گیرد.
              </p>
            </ProductionCard>
          </div>
        </div>

        {/* Action bar */}
        <div className="mt-6 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card p-4 shadow-sm">
          <Link
            href={isEdit && existing ? `/admin/production/${existing.id}` : '/admin/production'}
            data-testid="production-bom-form-cancel"
            className="inline-flex h-10 items-center rounded-xl px-4 text-sm font-medium text-muted-foreground transition hover:bg-secondary hover:text-foreground"
          >
            انصراف و خروج
          </Link>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="submit"
              data-testid="production-bom-form-submit"
              disabled={isSaving || selfApproval}
              className="inline-flex h-10 items-center gap-2 rounded-xl border border-border bg-muted px-4 text-sm font-semibold text-foreground transition hover:bg-muted/70 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Save className="h-4 w-4" aria-hidden="true" />
              {isEdit ? 'ذخیرهٔ تغییرات' : 'ذخیره به عنوان پیش‌نویس'}
            </button>
            {!isEdit && (
              <button
                type="submit"
                data-testid="production-bom-form-submit-items"
                disabled={isSaving || selfApproval}
                className="inline-flex h-10 items-center gap-2 rounded-xl bg-primary px-5 text-sm font-semibold text-primary-foreground shadow-md transition hover:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Send className="h-4 w-4" aria-hidden="true" />
                ایجاد و افزودن اقلام
              </button>
            )}
          </div>
        </div>
      </form>
    </div>
  );
}
