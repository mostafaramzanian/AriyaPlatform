'use client';

import * as React from 'react';

import { CoreEmpty, CoreError, CoreForbidden, CoreLoading } from '@/components/core/CoreStates';
import { useCorePermissions } from '@/components/core/useCorePermissions';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  HR_MAX_LEAVE_TYPE_CODE_LENGTH,
  HR_MAX_LEAVE_TYPE_NAME_LENGTH,
  HR_MAX_PAGE_SIZE,
  createHrLeaveType,
  fetchHrLeaveTypes,
  setHrLeaveTypeStatus,
  type HrLeaveType,
  type HrRecordStatus,
} from '@/lib/hr-api';
import { HrCard, HrNotice, HrRecordStatusBadge } from './hr-ui';

/**
 * CONFIGURATION BRIEF: the tenant's LEAVE-TYPE catalogue («انواع مرخصی») — the create form and the
 * ACTIVE/INACTIVE lifecycle, moved out of the leave register into the Settings Center.
 *
 * WHY IT MOVED, AND WHAT DID NOT MOVE WITH IT. Naming the kinds of leave an organization grants is
 * CONFIGURATION: nothing is seeded anywhere, every tenant states its own list, and the retirement
 * of an entry is the policy decision that decides what may still be requested. The register is the
 * RECORD of what people asked for, so the brief moved this surface to
 * «تنظیمات» → «منابع انسانی» → «انواع مرخصی», where every other configuration surface of the HR
 * module already lives. The REGISTER still reads the same catalogue with its own grant, because the
 * list is also its filter vocabulary and the precondition for submitting anything at all — a read
 * it always performed, unchanged.
 *
 * PERMISSIONS ARE THE ONES THE CONTROLLERS DECLARE, UNCHANGED:
 *   `hr.leave.read`   — the read `GET /hr/leave-types` enforces. Without it this panel issues
 *                       NOTHING and states the refusal instead.
 *   `hr.leave.manage` — the write every create and status route enforces. Without it the catalogue
 *                       is fully READABLE and the action column says so with an em dash, never a
 *                       disabled button that implies a grant might unlock it.
 *
 * THE LIFECYCLE IS A STATUS, NEVER A DELETE. A type that has ever been requested cannot be removed
 * from under its own history (`ON DELETE RESTRICT`), so the ONE act is the transition to the state
 * OPPOSITE the one the SERVER last sent — ACTIVE → بازنشستگی, INACTIVE → بازگرداندن به استفاده.
 * The button asks for that state explicitly rather than "toggling", so it can never request a
 * transition that means nothing.
 */

/** The catalogue's read — the same string the register's own read uses. */
const LEAVE_READ = 'hr.leave.read';

/** The write grant: naming a kind of leave, retiring one, returning one to use. */
const LEAVE_MANAGE = 'hr.leave.manage';

interface TypeForm {
  code: string;
  name: string;
}

const EMPTY_TYPE_FORM: TypeForm = { code: '', name: '' };

interface Notice {
  tone: 'ok' | 'error';
  message: string;
}

/** The API's own message when it gave one, and this panel's Persian sentence otherwise. */
function describe(err: unknown, fallback: string): string {
  return err instanceof Error && err.message.length > 0 ? err.message : fallback;
}

export function HrLeaveTypesPanel() {
  const { permissions, isLoading: isPermissionsLoading } = useCorePermissions(true);

  const canRead = permissions.includes(LEAVE_READ);
  const canManage = permissions.includes(LEAVE_MANAGE);

  const [types, setTypes] = React.useState<HrLeaveType[]>([]);
  const [isReadFailed, setReadFailed] = React.useState(false);
  const [catalogueToken, setCatalogueToken] = React.useState(0);

  const [typeForm, setTypeForm] = React.useState<TypeForm>(EMPTY_TYPE_FORM);
  const [isTypeSubmitting, setTypeSubmitting] = React.useState(false);
  const [busyTypeId, setBusyTypeId] = React.useState<string | null>(null);
  const [notice, setNotice] = React.useState<Notice | null>(null);

  /**
   * The catalogue's own retry path: the failure flag and the token are reset and bumped in one
   * commit, so a retry never leaves the previous failure on screen.
   */
  const reloadCatalogue = () => {
    setReadFailed(false);
    setCatalogueToken((value) => value + 1);
  };

  /**
   * The catalogue, read with the grant that endpoint answers to.
   *
   * It is read at the API's own page cap: this list is a CATALOGUE, not a register, and a tenant
   * that had to page through its own leave kinds to find one would be reading a truncated policy.
   */
  React.useEffect(() => {
    if (isPermissionsLoading || !canRead) return;

    let active = true;

    fetchHrLeaveTypes({ pageSize: HR_MAX_PAGE_SIZE })
      .then((page) => {
        if (active) setTypes(page.items);
      })
      .catch(() => {
        if (!active) return;
        setTypes([]);
        setReadFailed(true);
      });

    return () => {
      active = false;
    };
  }, [isPermissionsLoading, canRead, catalogueToken]);

  /**
   * The submit control's own precondition: both values STATED, and nothing about the leave they
   * name. `code` is an identity node — it is never sent as an edit — and the server re-validates
   * uniqueness and the length, so this only refuses to send an empty field.
   */
  const canSubmitType = typeForm.code.trim().length > 0 && typeForm.name.trim().length > 0;

  /** Adds a kind of leave to the tenant's own catalogue — `POST /hr/leave-types`. */
  const submitType = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canSubmitType || isTypeSubmitting) return;

    setTypeSubmitting(true);
    setNotice(null);

    try {
      const created = await createHrLeaveType({
        code: typeForm.code.trim(),
        name: typeForm.name.trim(),
      });

      setTypeForm(EMPTY_TYPE_FORM);
      setNotice({ tone: 'ok', message: `نوع مرخصی «${created.name}» ثبت شد.` });
      // The list is re-read rather than patched: the entry this panel now names is the SERVER's row.
      reloadCatalogue();
    } catch (err: unknown) {
      setNotice({ tone: 'error', message: describe(err, 'ثبت نوع مرخصی با خطا مواجه شد.') });
    } finally {
      setTypeSubmitting(false);
    }
  };

  /**
   * Retires a catalogue entry or returns it to use — the ONLY lifecycle act, because a type that
   * has ever been requested cannot be deleted from under its own history.
   */
  const toggleType = async (type: HrLeaveType) => {
    // The next state is chosen from the state the SERVER sent, so the button can never ask for a
    // transition that means nothing.
    const next: HrRecordStatus = type.status === 'ACTIVE' ? 'INACTIVE' : 'ACTIVE';

    setBusyTypeId(type.id);
    setNotice(null);

    try {
      const updated = await setHrLeaveTypeStatus(type.id, next);
      setNotice({
        tone: 'ok',
        message:
          updated.status === 'ACTIVE'
            ? `نوع مرخصی «${updated.name}» دوباره در دسترس است.`
            : `نوع مرخصی «${updated.name}» بازنشسته شد.`,
      });
      reloadCatalogue();
    } catch (err: unknown) {
      setNotice({
        tone: 'error',
        message: describe(err, 'تغییر وضعیت نوع مرخصی با خطا مواجه شد.'),
      });
    } finally {
      setBusyTypeId(null);
    }
  };

  if (isPermissionsLoading) return <CoreLoading lines={4} />;

  /* The refusal, and then the catalogue's own card. */
  if (!canRead) {
    return <CoreForbidden message="برای مدیریت انواع مرخصی به مجوز hr.leave.read نیاز دارید." />;
  }

  return (
    <HrCard title="انواع مرخصی" testId="hr-leave-catalogue">
      <p className="mb-4 text-xs text-muted-foreground" data-testid="hr-leave-catalogue-scope">
        فهرست انواع مرخصی متعلق به این سازمان است و هیچ نوعی از پیش ثبت نشده است.
      </p>

      {/* The panel's OWN notice: its actions report here, never into the register's message. */}
      {notice && (
        <div className="mb-4">
          <HrNotice tone={notice.tone} message={notice.message} />
        </div>
      )}

      {isReadFailed ? (
        <CoreError message="دریافت انواع مرخصی با خطا مواجه شد." onRetry={reloadCatalogue} />
      ) : types.length === 0 ? (
        <CoreEmpty message="هنوز نوع مرخصی ثبت نشده است." />
      ) : (
        <div className="overflow-x-auto rounded-2xl border border-border bg-card">
          <table className="w-full min-w-[40rem] text-right" data-testid="hr-leave-type-table">
            <thead className="bg-muted/50 text-xs text-muted-foreground">
              <tr>
                <th className="px-4 py-3 font-medium">کد</th>
                <th className="px-4 py-3 font-medium">نام</th>
                <th className="px-4 py-3 font-medium">وضعیت</th>
                <th className="px-4 py-3 font-medium">اقدام</th>
              </tr>
            </thead>
            <tbody>
              {types.map((type) => (
                <tr
                  key={type.id}
                  className="border-t border-border"
                  data-testid={`hr-leave-type-row-${type.id}`}
                >
                  <td className="px-4 py-3 font-mono text-xs text-muted-foreground">{type.code}</td>
                  <td className="px-4 py-3 text-sm text-foreground">{type.name}</td>
                  <td className="px-4 py-3">
                    <HrRecordStatusBadge status={type.status} />
                  </td>
                  <td className="px-4 py-3 text-sm">
                    {canManage ? (
                      <Button
                        type="button"
                        data-testid={`hr-leave-type-toggle-${type.id}`}
                        disabled={busyTypeId === type.id}
                        onClick={() => toggleType(type)}
                        className="bg-muted text-foreground hover:bg-muted/80 disabled:opacity-40"
                      >
                        {type.status === 'ACTIVE' ? 'بازنشستگی' : 'بازگرداندن به استفاده'}
                      </Button>
                    ) : (
                      // An em dash, not a disabled button: no grant is waiting to unlock it.
                      <span className="text-muted-foreground">—</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {canManage && (
        <form className="mt-4 grid gap-4 sm:grid-cols-2" onSubmit={submitType}>
          <Input
            id="hr-leave-type-code"
            name="code"
            label="کد نوع مرخصی"
            required
            maxLength={HR_MAX_LEAVE_TYPE_CODE_LENGTH}
            value={typeForm.code}
            onChange={(event) => setTypeForm((prev) => ({ ...prev, code: event.target.value }))}
          />
          <Input
            id="hr-leave-type-name"
            name="name"
            label="نام نوع مرخصی"
            required
            maxLength={HR_MAX_LEAVE_TYPE_NAME_LENGTH}
            value={typeForm.name}
            onChange={(event) => setTypeForm((prev) => ({ ...prev, name: event.target.value }))}
          />
          <div className="sm:col-span-2">
            <Button
              type="submit"
              data-testid="hr-leave-type-submit"
              disabled={!canSubmitType || isTypeSubmitting}
            >
              افزودن نوع مرخصی
            </Button>
          </div>
        </form>
      )}
    </HrCard>
  );
}