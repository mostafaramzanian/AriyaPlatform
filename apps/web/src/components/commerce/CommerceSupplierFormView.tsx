'use client';

import * as React from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowRight, Building2, Save } from 'lucide-react';

import { CoreError, CoreForbidden, CoreLoading } from '@/components/core/CoreStates';
import { CoreSelect } from '@/components/core/CoreSelect';
import { useCorePermissions } from '@/components/core/useCorePermissions';
import { useAuth } from '@/components/providers/AuthProvider';
import { CoreApiError } from '@/lib/core-http';
import {
  SUPPLIER_ENTITY_TYPES,
  SUPPLIER_STATUSES,
  createSupplier,
  fetchSupplier,
  updateSupplier,
  type CreateSupplierInput,
  type SupplierDetail,
  type SupplierEntityType,
  type SupplierStatus,
  type UpdateSupplierInput,
} from '@/lib/supplier-api';

/**
 * The supplier create/edit form — `/admin/commerce/suppliers/new` and
 * `/admin/commerce/suppliers/[id]/edit`.
 *
 * WRITES GO ONLY WHERE THE SERVER ALLOWS THEM. Both modes require
 * `commerce.supplier.manage` (presentation gate; the API re-asks). The edit
 * mode loads the ordinary DETAIL projection — the form has no banking
 * fields at all, so an edited row can never echo a SHEBA or card number
 * back onto a screen the directory contract keeps clear of them.
 *
 * EMPTY MEANS CLEAR, TRIMMED MEANS STORED. Every text field is trimmed on
 * submit and blanked fields are DROPPED from the payload (the backend
 * trims-blanks to NULL itself; the DTO's `whitelist` refuses unknown keys,
 * so nothing else is sent). The LEGAL-requires-`companyName` rule is
 * enforced by the SERVER; this form mirrors it as a convenience and still
 * surfaces the server's own refusal if the two ever disagree.
 */

interface FormState {
  entityType: SupplierEntityType;
  name: string;
  companyName: string;
  nationalCode: string;
  shebaNumber: string;
  cardNumber: string;
  bankName: string;
  address: string;
  phone: string;
  email: string;
  notes: string;
  status: SupplierStatus;
}

const EMPTY_FORM: FormState = {
  entityType: 'INDIVIDUAL',
  name: '',
  companyName: '',
  nationalCode: '',
  shebaNumber: '',
  cardNumber: '',
  bankName: '',
  address: '',
  phone: '',
  email: '',
  notes: '',
  status: 'ACTIVE',
};

function toFormState(supplier: SupplierDetail): FormState {
  return {
    entityType: supplier.entityType,
    name: supplier.name,
    companyName: supplier.companyName ?? '',
    nationalCode: '',
    shebaNumber: '',
    cardNumber: '',
    bankName: '',
    address: supplier.address ?? '',
    phone: supplier.phone ?? '',
    email: supplier.email ?? '',
    notes: supplier.notes ?? '',
    status: supplier.status,
  };
}

/** Trim every field; drop the blanks — the payload carries only stated facts. */
function toPayload(form: FormState): CreateSupplierInput {
  const payload: CreateSupplierInput = {
    entityType: form.entityType,
    name: form.name.trim(),
  };
  const companyName = form.companyName.trim();
  if (companyName !== '') payload.companyName = companyName;
  const nationalCode = form.nationalCode.trim();
  if (nationalCode !== '') payload.nationalCode = nationalCode;
  const shebaNumber = form.shebaNumber.trim();
  if (shebaNumber !== '') payload.shebaNumber = shebaNumber;
  const cardNumber = form.cardNumber.trim();
  if (cardNumber !== '') payload.cardNumber = cardNumber;
  const bankName = form.bankName.trim();
  if (bankName !== '') payload.bankName = bankName;
  const address = form.address.trim();
  if (address !== '') payload.address = address;
  const phone = form.phone.trim();
  if (phone !== '') payload.phone = phone;
  const email = form.email.trim();
  if (email !== '') payload.email = email;
  const notes = form.notes.trim();
  if (notes !== '') payload.notes = notes;
  if (form.status !== 'ACTIVE') payload.status = form.status;
  return payload;
}

export function CommerceSupplierFormView({ supplierId }: { supplierId?: string }) {
  const router = useRouter();
  const { isAuthenticated } = useAuth();
  const rbac = useCorePermissions(isAuthenticated);
  const enforcePermissions = !rbac.isLoading && !rbac.error;
  const canManage = !enforcePermissions || rbac.permissions.includes('commerce.supplier.manage');

  const isEdit = supplierId !== undefined;

  const [form, setForm] = React.useState<FormState>(EMPTY_FORM);
  const [loadError, setLoadError] = React.useState<string | null>(null);
  const [loaded, setLoaded] = React.useState(!isEdit);
  const [submitError, setSubmitError] = React.useState<string | null>(null);
  const [isSubmitting, setSubmitting] = React.useState(false);

  React.useEffect(() => {
    if (!isAuthenticated || !canManage || !isEdit || loaded) return;
    let cancelled = false;
    void (async () => {
      try {
        const supplier = await fetchSupplier(supplierId);
        if (cancelled) return;
        setForm(toFormState(supplier));
        setLoaded(true);
      } catch (err) {
        if (cancelled) return;
        setLoadError(
          err instanceof CoreApiError ? err.message : 'بارگذاری اطلاعات تأمین‌کننده ناموفق بود.'
        );
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [isAuthenticated, canManage, isEdit, loaded, supplierId]);

  if (!isAuthenticated) return null;
  if (enforcePermissions && !canManage) {
    return (
      <CoreForbidden message="برای ثبت یا ویرایش تأمین‌کننده، دسترسی «commerce.supplier.manage» لازم است." />
    );
  }

  const set = (key: keyof FormState) => (value: string) =>
    setForm((previous) => ({ ...previous, [key]: value }));

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitError(null);

    const payload = toPayload(form);
    if (payload.name === '') {
      setSubmitError('نام تأمین‌کننده اجباری است.');
      return;
    }
    if (payload.entityType === 'LEGAL' && !payload.companyName) {
      setSubmitError('برای شخص حقوقی، نام شرکت اجباری است.');
      return;
    }

    setSubmitting(true);
    try {
      const saved = isEdit
        ? await updateSupplier(supplierId, payload as UpdateSupplierInput)
        : await createSupplier(payload);
      router.push(`/admin/commerce/suppliers/${saved.id}`);
    } catch (err) {
      setSubmitError(
        err instanceof CoreApiError ? err.message : 'ثبت اطلاعات تأمین‌کننده ناموفق بود.'
      );
    } finally {
      setSubmitting(false);
    }
  }

  if (isEdit && !loaded && !loadError) return <CoreLoading />;

  const field =
    'h-10 w-full rounded-xl border border-border bg-background px-3 text-sm text-foreground outline-none transition focus:border-ring';

  return (
    <div className="space-y-6" data-testid="supplier-form-view">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <Building2 className="h-6 w-6 text-muted-foreground" aria-hidden="true" />
          <div>
            <h1 className="text-xl font-semibold text-foreground">
              {isEdit ? 'ویرایش تأمین‌کننده' : 'ثبت تأمین‌کنندهٔ جدید'}
            </h1>
            <p className="mt-1 text-sm text-muted-foreground">
              {isEdit
                ? 'تغییرات در سمت سرور اعتبارسنجی می‌شوند؛ فیلدهای بانکی از این فرم در دسترس نیستند.'
                : 'نام و نوع تأمین‌کننده اجباری است؛ برای شخص حقوقی، نام شرکت نیز اجباری است.'}
            </p>
          </div>
        </div>
        <Link
          href={isEdit ? `/admin/commerce/suppliers/${supplierId}` : '/admin/commerce/suppliers'}
          className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-border px-4 text-sm font-medium text-foreground transition hover:bg-secondary"
        >
          <ArrowRight className="h-4 w-4" aria-hidden="true" />
          بازگشت
        </Link>
      </div>

      {loadError && (
        <div data-testid="supplier-form-load-error">
          <CoreError message={loadError} />
        </div>
      )}

      <form
        data-testid="supplier-form"
        className="space-y-4 rounded-2xl border border-border bg-card p-5"
        onSubmit={(event) => void submit(event)}
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="space-y-1">
            <span className="text-xs text-muted-foreground">نوع تأمین‌کننده *</span>
            <CoreSelect
              value={form.entityType}
              onChange={set('entityType')}
              options={SUPPLIER_ENTITY_TYPES.map((value) => ({
                value,
                label: value === 'LEGAL' ? 'حقوقی' : 'حقیقی',
              }))}
              ariaLabel="نوع تأمین‌کننده"
              testId="supplier-form-entityType"
            />
          </label>
          <label className="space-y-1">
            <span className="text-xs text-muted-foreground">نام *</span>
            <input
              data-testid="supplier-form-name"
              value={form.name}
              onChange={(event) => set('name')(event.target.value)}
              className={field}
              autoComplete="off"
            />
          </label>
          <label className="space-y-1">
            <span className="text-xs text-muted-foreground">نام شرکت {form.entityType === 'LEGAL' ? '*' : ''}</span>
            <input
              data-testid="supplier-form-companyName"
              value={form.companyName}
              onChange={(event) => set('companyName')(event.target.value)}
              className={field}
              autoComplete="off"
            />
          </label>
          <label className="space-y-1">
            <span className="text-xs text-muted-foreground">کد ملی / شناسه</span>
            <input
              data-testid="supplier-form-nationalCode"
              value={form.nationalCode}
              onChange={(event) => set('nationalCode')(event.target.value)}
              className={field}
              inputMode="numeric"
              placeholder="۱۰ رقم"
              autoComplete="off"
            />
          </label>
        </div>

        <fieldset className="space-y-4 rounded-xl border border-border/60 p-4" data-testid="supplier-form-banking">
          <legend className="px-2 text-xs font-medium text-muted-foreground">
            اطلاعات بانکی (در دایرکتوری ذخیره می‌شود؛ نمایش آن در صفحهٔ جزئیات فقط با دسترسی مدیریت تأمین‌کنندگان)
          </legend>
          <div className="grid gap-4 sm:grid-cols-3">
            <label className="space-y-1">
              <span className="text-xs text-muted-foreground">شماره شبا</span>
              <input
                data-testid="supplier-form-shebaNumber"
                value={form.shebaNumber}
                onChange={(event) => set('shebaNumber')(event.target.value)}
                className={field}
                dir="ltr"
                placeholder="IR…"
                autoComplete="off"
              />
            </label>
            <label className="space-y-1">
              <span className="text-xs text-muted-foreground">شماره کارت</span>
              <input
                data-testid="supplier-form-cardNumber"
                value={form.cardNumber}
                onChange={(event) => set('cardNumber')(event.target.value)}
                className={field}
                dir="ltr"
                inputMode="numeric"
                autoComplete="off"
              />
            </label>
            <label className="space-y-1">
              <span className="text-xs text-muted-foreground">بانک</span>
              <input
                data-testid="supplier-form-bankName"
                value={form.bankName}
                onChange={(event) => set('bankName')(event.target.value)}
                className={field}
                autoComplete="off"
              />
            </label>
          </div>
        </fieldset>

        <div className="grid gap-4 sm:grid-cols-2">
          <label className="space-y-1">
            <span className="text-xs text-muted-foreground">تلفن</span>
            <input
              data-testid="supplier-form-phone"
              value={form.phone}
              onChange={(event) => set('phone')(event.target.value)}
              className={field}
              dir="ltr"
              autoComplete="off"
            />
          </label>
          <label className="space-y-1">
            <span className="text-xs text-muted-foreground">رایانامه</span>
            <input
              data-testid="supplier-form-email"
              value={form.email}
              onChange={(event) => set('email')(event.target.value)}
              className={field}
              dir="ltr"
              autoComplete="off"
            />
          </label>
        </div>

        <label className="block space-y-1">
          <span className="text-xs text-muted-foreground">نشانی</span>
          <textarea
            data-testid="supplier-form-address"
            value={form.address}
            onChange={(event) => set('address')(event.target.value)}
            rows={2}
            className="w-full rounded-xl border border-border bg-background px-3 py-2 text-sm text-foreground outline-none transition focus:border-ring"
          />
        </label>

        <label className="block space-y-1">
          <span className="text-xs text-muted-foreground">یادداشت</span>
          <textarea
            data-testid="supplier-form-notes"
            value={form.notes}
            onChange={(event) => set('notes')(event.target.value)}
            rows={2}
            className="w-full rounded-xl border border-border bg-background px-3 py-2 text-sm text-foreground outline-none transition focus:border-ring"
          />
        </label>

        <label className="flex items-center gap-3">
          <span className="text-xs text-muted-foreground">وضعیت</span>
          <CoreSelect
            value={form.status}
            onChange={set('status')}
            options={SUPPLIER_STATUSES.map((value) => ({
              value,
              label: value === 'ACTIVE' ? 'فعال' : 'غیرفعال',
            }))}
            ariaLabel="وضعیت تأمین‌کننده"
            testId="supplier-form-status"
          />
        </label>

        {submitError && (
          <div data-testid="supplier-form-error">
            <CoreError message={submitError} />
          </div>
        )}

        <div className="flex items-center justify-end gap-2 border-t border-border/60 pt-4">
          <button
            type="submit"
            data-testid="supplier-form-submit"
            disabled={isSubmitting}
            className="inline-flex h-10 items-center gap-1.5 rounded-xl bg-primary px-5 text-sm font-medium text-primary-foreground transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-60"
          >
            <Save className="h-4 w-4" aria-hidden="true" />
            {isSubmitting ? 'در حال ثبت…' : isEdit ? 'ذخیرهٔ تغییرات' : 'ثبت تأمین‌کننده'}
          </button>
        </div>
      </form>
    </div>
  );
}
