'use client';

import * as React from 'react';
import Link from 'next/link';
import {
  Briefcase,
  Building2,
  ChevronLeft,
  ChevronRight,
  ClipboardList,
  Columns,
  Download,
  Eye,
  FileWarning,
  Hash,
  Image as ImageIcon,
  Info,
  Link2,
  Lock,
  MoreHorizontal,
  Network,
  Pencil,
  PenLine,
  Phone,
  RefreshCw,
  Search,
  ShieldCheck,
  TrendingUp,
  Upload,
  User,
  UserPlus,
  UserX,
  Users,
  X,
} from 'lucide-react';

import { CoreApiError } from '@/lib/core-http';
import { useReloadToken } from '@/hooks/use-reload-token';
import { useDismissableOverlay } from '@/hooks/use-dismissable-overlay';
import { useCorePermissions } from '@/components/core/useCorePermissions';
import { CoreEmpty, CoreError, CoreForbidden, CoreLoading } from '@/components/core/CoreStates';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, type SelectOption } from '@/components/ui/select';
import { DropdownPanel } from '@/components/ui/dropdown-panel';
import { formatJalali } from '@/lib/jalali';
import { fetchDirectory, type DirectoryMember } from '@/lib/directory-api';
import { assignCoreRole, fetchAssignableRoles, type CoreRole } from '@/lib/rbac-api';
import { uploadUserAvatar, createUserAccount } from '@/lib/users-api';
import { uploadUserSignature } from '@/lib/correspondence-api';
import {
  HR_DEFAULT_PAGE_SIZE,
  HR_EMPLOYMENT_TYPES,
  HR_MAX_PAGE_SIZE,
  createHrEmployee,
  downloadHrEmployeesXlsx,
  fetchHrEmployeeSummary,
  fetchHrEmployees,
  fetchNextHrEmployeeCode,
  fetchHrPositions,
  fetchHrUnits,
  hrDateLabel,
  hrDisplayName,
  hrEmployeeStatusLabel,

  hrEmploymentTypeLabel,
  importHrEmployees,
  type HrEmployee,
  type HrEmployeeImportRow,
  type HrEmployeeStatus,
  type HrEmployeeSummary,
  type HrEmploymentType,
  type HrOrganizationUnit,
  type HrPosition,
} from '@/lib/hr-api';
import { HrNotice, HrPageHeading } from './hr-ui';

/**
 * ui-redesign: the personnel directory — `/home/hr/employees` — rebuilt to the
 * Stitch «مدیریت پرونده‌های پرسنلی» anatomy: breadcrumb, KPI strip, filter bar with
 * active-filter chips, an enterprise table with row selection and column settings,
 * a footer that pairs «تعداد سطر» with page pills, and a live-read status strip.
 *
 * FOUR PERMISSIONS DECIDE WHAT THIS SCREEN OFFERS, AND EACH ONE IS THE STRING THE
 * BACKEND ACTUALLY ENFORCES:
 *
 *   * `hr.employees.read`      — the directory itself (`GET /hr/employees`);
 *   * `hr.employees.manage`    — the create form (`POST /hr/employees`) and the bulk
 *                                import (`POST /hr/employees/import`);
 *   * `hr.organization.read`   — the unit picker/filter (`GET /hr/organization/units`);
 *   * `hr.positions.read`      — the position picker/filter (`GET /hr/positions`).
 *
 * The last two are NOT decoration: an employee CANNOT be created without a unit and a
 * position (the backend requires both on the first interval), so an HR manager who holds
 * `manage` but cannot read the catalogues is told that plainly instead of being shown a
 * form whose dropdowns are empty. No request is issued for a permission the caller lacks —
 * it would be a guaranteed 403 and would surface as a broken picker.
 *
 * NOTHING IS SENT THAT THE API DOES NOT DECLARE. There is no `tenantId` in the filters, no
 * `tenantId`/`id`/actor field in the create payload, and `status` on create is one of the two
 * MANUAL statuses. `TERMINATED` is not reachable from this screen at all: employment ends
 * through the termination action on the personnel file, which closes the open interval on a
 * chosen date.
 */

const EMPLOYEES_READ = 'hr.employees.read';
const EMPLOYEES_MANAGE = 'hr.employees.manage';
const ORGANIZATION_READ = 'hr.organization.read';
const POSITIONS_READ = 'hr.positions.read';
/** The «انتخاب کاربر» SSO picker searches the Core directory, which answers to this grant. */
const USERS_READ = 'admin.users.read';
/** «سطح دسترسی اولیه» assigns a Core role after the record is created — this grant gates it. */
const ROLES_ASSIGN = 'admin.roles.assign';

const SEARCH_DEBOUNCE_MS = 350;
const PAGE_SIZE_OPTIONS = [10, 20, 50];

type LinkedFilter = '' | 'linked' | 'unlinked';

interface Filters {
  search: string;
  status: HrEmployeeStatus | '';
  organizationUnitId: string;
  positionId: string;
  linked: LinkedFilter;
}

const EMPTY_FILTERS: Filters = {
  search: '',
  status: '',
  organizationUnitId: '',
  positionId: '',
  linked: '',
};

interface CreateForm {
  employeeCode: string;
  employmentType: HrEmploymentType;
  startDate: string;
  organizationUnitId: string;
  positionId: string;
  managerEmployeeId: string;
  userId: string;
  /**
   * The initial RBAC role to grant the LINKED Core user — `''` means none. This is
   * deliberately NOT part of `HrEmployeeInput`: HR owns no roles (§16), so the value
   * travels to `POST /rbac/assign-role` AFTER the employee exists, never inside the
   * personnel payload.
   */
  accessRoleId: string;
  /**
   * Optional profile assets for the LINKED Core user, captured at registration:
   * the photo travels to `POST /users/:id/avatar` and the signature to
   * `POST /correspondence/signatures/user/:id` AFTER the personnel record is
   * created — never inside the HR payload. `null` means not provided.
   */
  avatarFile: File | null;
  signatureFile: File | null;
  /**
   * 'link' attaches an EXISTING Core account (`userId`); 'create' provisions a
   * new one through `POST /users` first and the returned id becomes `userId`.
   */
  accountMode: 'link' | 'create';
  newEmail: string;
  newPassword: string;
  // Personal profile (HR-owned PII → `EmployeeProfile`).
  firstName: string;
  lastName: string;
  fatherName: string;
  motherName: string;
  birthDate: string;
  maritalStatus: '' | 'SINGLE' | 'MARRIED' | 'DIVORCED' | 'WIDOWED';
  nationalCode: string;
  educationDegree: '' | 'DIPLOMA' | 'ASSOCIATE' | 'BACHELOR' | 'MASTER' | 'DOCTORATE' | 'OTHER';
  phoneLandline: string;
  phoneMobile: string;
  homeAddress: string;
}

const EMPTY_CREATE_FORM: CreateForm = {
  employeeCode: '',
  employmentType: 'FULL_TIME',
  startDate: '',
  organizationUnitId: '',
  positionId: '',
  managerEmployeeId: '',
  userId: '',
  accessRoleId: '',
  avatarFile: null,
  signatureFile: null,
  accountMode: 'link',
  newEmail: '',
  newPassword: '',
  firstName: '',
  lastName: '',
  fatherName: '',
  motherName: '',
  birthDate: '',
  maritalStatus: '',
  nationalCode: '',
  educationDegree: '',
  phoneLandline: '',
  phoneMobile: '',
  homeAddress: '',
};

/**
 * The localStorage slot for «ذخیره به عنوان پیش‌نویس»: serializable scalar fields only —
 * `File` objects cannot round-trip through JSON, so avatar/signature are excluded on
 * write and re-null'd on read.
 */
const HR_CREATE_DRAFT_KEY = 'hr-employee-create-draft';

/**
 * The four registration sections as the Stitch stepper presents them — the stepper is
 * anchor navigation (each entry scrolls to its section id); `activeStep` mirrors the
 * LAST CLICKED anchor rather than tracking scroll position.
 */
const CREATE_STEPS = [
  { id: 'section-org', step: 'مرحله ۱', title: 'اطلاعات سازمانی', icon: Briefcase },
  { id: 'section-identity', step: 'مرحله ۲', title: 'مشخصات هویتی', icon: User },
  { id: 'section-sso', step: 'مرحله ۳', title: 'حساب و دسترسی (SSO)', icon: ShieldCheck },
  { id: 'section-contact', step: 'مرحله ۴', title: 'تماس و سکونت', icon: Phone },
] as const;

/**
 * «سن دقیق: N سال و M ماه» from a Gregorian ISO birth date — computed in UTC so the
 * label cannot shift with the viewer's timezone.
 */
function ageLabel(iso: string): string | null {
  if (!ISO_DATE_PATTERN.test(iso)) return null;
  const birth = new Date(`${iso}T00:00:00Z`);
  const now = new Date();
  let years = now.getUTCFullYear() - birth.getUTCFullYear();
  let months = now.getUTCMonth() - birth.getUTCMonth();
  if (now.getUTCDate() < birth.getUTCDate()) months -= 1;
  if (months < 0) {
    years -= 1;
    months += 12;
  }
  if (years < 0 || years > 130) return null;
  return `سن دقیق: ${years.toLocaleString('fa-IR')} سال و ${months.toLocaleString('fa-IR')} ماه`;
}

/** A blank select value means "no filter", which the query builder then omits entirely. */
function orUndefined(value: string): string | undefined {
  return value.length > 0 ? value : undefined;
}

/** `YYYY-MM-DD` in Latin digits — the only date shape this API accepts. */
const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

const fa = (n: number) => n.toLocaleString('fa-IR');

/* ------------------------------------------------------------------------- */
/* KPI strip                                                                  */
/* ------------------------------------------------------------------------- */

/** A 100×32 sparkline — the last six months of hires, area-filled. */
function Sparkline({ series }: { series: number[] }) {
  const max = Math.max(1, ...series);
  const points = series.map((v, i) => `${(i / (series.length - 1)) * 100},${30 - (v / max) * 26}`);
  const line = `0,32 ${points.join(' ')} 100,32`;
  return (
    <svg viewBox="0 0 100 32" className="mt-3 h-8 w-full text-primary/70" aria-hidden="true">
      <polyline points={points.join(' ')} fill="none" stroke="currentColor" strokeWidth="2" />
      <polygon points={line} fill="currentColor" opacity="0.12" />
    </svg>
  );
}

/**
 * The Stitch KPI anatomy: an icon chip and a state badge on the top row, the big
 * number with its unit, the caption under it, and a footer visualization
 * (sparkline / progress / status dot).
 */
function KpiCard({
  icon,
  iconTone = 'bg-primary/10 text-primary',
  label,
  value,
  valueTone,
  suffix,
  footer,
}: {
  icon: React.ReactNode;
  iconTone?: string;
  label: string;
  value: React.ReactNode;
  valueTone?: string;
  suffix?: string;
  footer?: React.ReactNode;
}) {
  return (
    <div className="relative flex flex-col justify-between overflow-hidden rounded-2xl border border-border bg-card p-4 shadow-sm sm:p-5">
      <div className="flex items-start justify-between">
        <div className="flex flex-col">
          <span className="text-xs font-medium text-muted-foreground">{label}</span>
          <div className="mt-1 flex items-baseline gap-2">
            <span
              className={`text-3xl font-bold tabular-nums tracking-tight ${valueTone ?? 'text-foreground'}`}
            >
              {value}
            </span>
            {suffix && <span className="text-xs text-muted-foreground">{suffix}</span>}
          </div>
        </div>
        <span className={`grid h-10 w-10 shrink-0 place-items-center rounded-xl ${iconTone}`}>
          {icon}
        </span>
      </div>
      {footer && <div className="mt-4 pt-2">{footer}</div>}
    </div>
  );
}

/* ------------------------------------------------------------------------- */
/* Table cells                                                                */
/* ------------------------------------------------------------------------- */

const STATUS_PILL: Record<HrEmployeeStatus, string> = {
  ACTIVE: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400',
  INACTIVE: 'border-amber-500/30 bg-amber-500/10 text-amber-600 dark:text-amber-400',
  TERMINATED: 'border-border bg-muted text-muted-foreground',
};
const STATUS_DOT: Record<HrEmployeeStatus, string> = {
  ACTIVE: 'bg-emerald-500',
  INACTIVE: 'bg-amber-500',
  TERMINATED: 'bg-muted-foreground',
};

function StatusPill({ status }: { status: HrEmployeeStatus }) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-[11.5px] font-semibold ${STATUS_PILL[status]}`}
    >
      <span className={`h-1.5 w-1.5 rounded-full ${STATUS_DOT[status]}`} aria-hidden="true" />
      {hrEmployeeStatusLabel(status)}
    </span>
  );
}

/** The «حساب کاربری سامانه» cell — «متصل (SSO فعال)» vs «فاقد حساب سامانه», per the reference. */
function AccountCell({ employee }: { employee: HrEmployee }) {
  if (employee.userId) {
    return (
      <span className="inline-flex items-center gap-1 text-xs text-emerald-600 dark:text-emerald-400">
        <Link2 className="h-3.5 w-3.5" aria-hidden="true" />
        <span>متصل (SSO فعال)</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 rounded bg-muted px-2 py-0.5 text-xs text-muted-foreground">
      <UserX className="h-3.5 w-3.5" aria-hidden="true" />
      <span>فاقد حساب سامانه</span>
    </span>
  );
}

function Avatar({ employee }: { employee: HrEmployee }) {
  const name = hrDisplayName(employee.identity, employee.employeeCode);
  if (employee.identity?.avatarUrl) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={employee.identity.avatarUrl}
        alt=""
        className="h-10 w-10 shrink-0 rounded-full border border-border object-cover"
      />
    );
  }
  const initials = name
    .split(' ')
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0])
    .join('');
  return (
    <span className="grid h-10 w-10 shrink-0 place-items-center rounded-full border border-border bg-secondary text-xs font-bold text-secondary-foreground">
      {initials || '؟'}
    </span>
  );
}

/* ------------------------------------------------------------------------- */
/* Column settings                                                            */
/* ------------------------------------------------------------------------- */

const COLUMN_KEYS = ['code', 'unit', 'position', 'status', 'startDate', 'account'] as const;
type ColumnKey = (typeof COLUMN_KEYS)[number];

const COLUMN_LABELS: Record<ColumnKey, string> = {
  code: 'کد پرسنلی',
  unit: 'واحد سازمانی',
  position: 'سمت سازمانی',
  status: 'وضعیت شغلی',
  startDate: 'تاریخ استخدام',
  account: 'حساب کاربری سامانه',
};

function ColumnSettings({
  hidden,
  onToggle,
}: {
  hidden: Set<ColumnKey>;
  onToggle: (key: ColumnKey) => void;
}) {
  const [open, setOpen] = React.useState(false);
  const ref = React.useRef<HTMLDivElement>(null);

  React.useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (ref.current && !ref.current.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  return (
    <div className="relative" ref={ref}>
      <button
        type="button"
        data-testid="hr-employee-columns"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="menu"
        aria-expanded={open}
        className="flex items-center gap-2 rounded-xl border border-border px-3 py-2 text-xs font-medium text-muted-foreground transition hover:bg-secondary hover:text-foreground"
      >
        <Columns className="h-4 w-4" aria-hidden="true" />
        تنظیم ستون‌ها
      </button>
      <DropdownPanel
        open={open}
        role="menu"
        aria-label="تنظیم ستون‌های جدول"
        className="absolute end-0 z-20 mt-2 w-52 overflow-hidden rounded-xl border border-border bg-popover p-2 shadow-elevated"
      >
        {COLUMN_KEYS.map((key) => (
          <label
            key={key}
            className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-sm transition hover:bg-secondary"
          >
            <input
              type="checkbox"
              checked={!hidden.has(key)}
              onChange={() => onToggle(key)}
              className="h-4 w-4 accent-[var(--primary)]"
            />
            {COLUMN_LABELS[key]}
          </label>
        ))}
      </DropdownPanel>
    </div>
  );
}

/* ------------------------------------------------------------------------- */
/* Bulk import                                                                */
/* ------------------------------------------------------------------------- */

/**
 * Minimal CSV row parser: `employeeCode,employmentType,startDate,unitCode,positionCode[,managerCode[,userId]]`.
 * `;` is accepted as a separator too — the Excel-exported CSVs a user actually has
 * are usually semicolon-delimited in Persian locales. Quoting is not supported:
 * a code field that contains a comma is rejected by validation anyway.
 */
function parseImportCsv(text: string): HrEmployeeImportRow[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('#'))
    .filter((line) => !/^employeeCode/i.test(line))
    .map((line) => {
      const [employeeCode = '', employmentType = 'FULL_TIME', startDate = '', unitCode = '', positionCode = '', managerEmployeeCode = '', userId = ''] =
        line.split(/[,;]/).map((cell) => cell.trim());
      const row: HrEmployeeImportRow = {
        employeeCode,
        employmentType: employmentType as HrEmploymentType,
        startDate,
        unitCode,
        positionCode,
      };
      if (managerEmployeeCode) row.managerEmployeeCode = managerEmployeeCode;
      if (userId) row.userId = userId;
      return row;
    });
}

function BulkImportDialog({
  isSaving,
  onClose,
  onImport,
}: {
  isSaving: boolean;
  onClose: () => void;
  onImport: (rows: HrEmployeeImportRow[]) => void;
}) {
  const [error, setError] = React.useState<string | null>(null);
  const [rows, setRows] = React.useState<HrEmployeeImportRow[] | null>(null);

  // The platform dismissal rule: Escape and a click on the empty area around the card
  // both close the dialog — and neither does while the batch is being written.
  const { backdropProps } = useDismissableOverlay({
    open: true,
    disabled: isSaving,
    onDismiss: onClose,
  });

  const handleFile = (file: File | undefined) => {
    setError(null);
    setRows(null);
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const parsed = parseImportCsv(String(reader.result ?? ''));
      if (parsed.length === 0) {
        setError('فایل خالی است یا ردیف قابل‌خواندنی ندارد.');
        return;
      }
      if (parsed.length > 500) {
        setError('حداکثر ۵۰۰ ردیف در هر بار‌گذاری پذیرفته می‌شود.');
        return;
      }
      setRows(parsed);
    };
    reader.onerror = () => setError('خواندن فایل با خطا مواجه شد.');
    reader.readAsText(file, 'utf-8');
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="بار‌گذاری گروهی پرسنل"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm"
      {...backdropProps}
      data-testid="hr-employee-import-dialog"
    >
      <div className="w-full max-w-lg rounded-2xl border border-border bg-card p-6 shadow-elevated">
        <h2 className="text-base font-semibold text-foreground">بار‌گذاری گروهی پرسنل</h2>
        <p className="mt-2 text-xs leading-6 text-muted-foreground">
          فایل CSV با ستون‌های
          <code dir="ltr" className="mx-1 rounded bg-muted px-1.5 py-0.5 text-[11px]">
            employeeCode, employmentType, startDate, unitCode, positionCode[, managerCode[, userId]]
          </code>
          — هر ردیف با همان قواعد ثبت تک‌پرونده بررسی می‌شود و خطا‌های ردیفی جداگانه گزارش می‌شوند.
        </p>
        <input
          type="file"
          accept=".csv,text/csv"
          data-testid="hr-employee-import-file"
          onChange={(event) => handleFile(event.target.files?.[0])}
          className="mt-4 block w-full text-sm text-muted-foreground file:me-3 file:rounded-xl file:border-0 file:bg-secondary file:px-4 file:py-2 file:text-sm file:text-foreground"
        />
        {rows && (
          <p className="mt-3 text-sm text-foreground" data-testid="hr-employee-import-count">
            {fa(rows.length)} ردیف آمادهٔ ثبت است.
          </p>
        )}
        {error && <HrNotice tone="error" message={error} />}
        <div className="mt-5 flex flex-wrap justify-end gap-2">
          <Button type="button" onClick={onClose} disabled={isSaving} className="bg-muted text-foreground hover:bg-muted/80">
            انصراف
          </Button>
          <Button
            type="button"
            data-testid="hr-employee-import-submit"
            disabled={!rows || isSaving}
            onClick={() => rows && onImport(rows)}
          >
            {isSaving ? 'در حال ثبت...' : 'شروع بار‌گذاری'}
          </Button>
        </div>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------------- */
/* Create form (unchanged contract)                                           */
/* ------------------------------------------------------------------------- */

/**
 * A UUID check that runs BEFORE the request, so a bad manually-typed `userId` is a
 * sentence in the form instead of a 400 from the global validation pipe.
 */
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * The create form — the Stitch «افزودن و ثبت پرونده پرسنلی جدید» anatomy: a titled card
 * with a live status pill and a security note, an iconed 2-column field grid, the
 * «تولید‌خودکار» code chip, an SSO account picker over the Core directory, the direct
 * manager as a REAL select over ACTIVE employees (never a raw UUID a human must know),
 * an initial RBAC access level over the assignable roles, and an honest footer note.
 *
 * `startDate` is picked through the shared Jalali picker (`type="date"` →
 * `JalaliDateInput`): the operator sees and selects شمسی days while the field's
 * value — and therefore the wire payload — stays Gregorian `YYYY-MM-DD`. The
 * dual-format hint still shows both calendars so an exported value can be
 * reconciled against the wire at a glance.
 *
 * THE ACCESS LEVEL IS NOT AN HR FIELD AND NEVER ENTERS THE HR PAYLOAD. HR owns no roles
 * (§16): the selection is granted through Core's `POST /rbac/assign-role` AFTER the
 * personnel record exists, and only when the session holds `admin.roles.assign`. Likewise
 * the SSO picker reads `GET /users/directory` only with `admin.users.read`; without it the
 * field degrades to a manual UUID entry that names the missing grant rather than a picker
 * that would 403.
 */
function CreateEmployeeForm({
  units,
  positions,
  isSaving,
  error,
  canUseDirectory,
  canAssignRoles,
  onCancel,
  onSubmit,
}: {
  units: HrOrganizationUnit[];
  positions: HrPosition[];
  isSaving: boolean;
  error: string | null;
  /** The session holds `admin.users.read` — the directory route's own gate. */
  canUseDirectory: boolean;
  /** The session holds `admin.roles.assign` — the assignable-roles / assign-role gates. */
  canAssignRoles: boolean;
  onCancel: () => void;
  onSubmit: (form: CreateForm) => void;
}) {
  // A saved draft (if any) hydrates the form once at mount — lazy initializer so the
  // read never runs during SSR and only on the first render of THIS open instance.
  const [form, setForm] = React.useState<CreateForm>(() => {
    if (typeof window === 'undefined') return EMPTY_CREATE_FORM;
    try {
      const raw = window.localStorage.getItem(HR_CREATE_DRAFT_KEY);
      if (!raw) return EMPTY_CREATE_FORM;
      const parsed = JSON.parse(raw) as Partial<CreateForm>;
      return { ...EMPTY_CREATE_FORM, ...parsed, avatarFile: null, signatureFile: null };
    } catch {
      return EMPTY_CREATE_FORM;
    }
  });
  const [localError, setLocalError] = React.useState<string | null>(null);

  /** The Stitch stepper: which section anchor was last clicked. */
  const [activeStep, setActiveStep] = React.useState<string>(CREATE_STEPS[0].id);

  /** One-shot «پیش‌نویس ذخیره شد» note — the draft is a local snapshot, not a record. */
  const [draftNote, setDraftNote] = React.useState<string | null>(null);

  /**
   * «ذخیره به عنوان پیش‌نویس» — a LOCAL snapshot of the scalar fields. Files and the
   * linked-account label do not serialize, so the draft restores every text/select
   * value but not the attachments.
   */
  const saveDraft = () => {
    const { avatarFile: _a, signatureFile: _s, ...serializable } = form;
    try {
      window.localStorage.setItem(HR_CREATE_DRAFT_KEY, JSON.stringify(serializable));
      setDraftNote('پیش‌نویس روی این مرورگر ذخیره شد؛ فایل‌ها در پیش‌نویس نگه‌داری نمی‌شوند.');
    } catch {
      setLocalError('ذخیره پیش‌نویس در مرورگر ممکن نشد.');
    }
  };

  /** «خروجی پیش‌نویس» — downloads the same serializable snapshot as a JSON file. */
  const exportDraft = () => {
    const { avatarFile: _a, signatureFile: _s, ...serializable } = form;
    const blob = new Blob([JSON.stringify(serializable, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `personnel-draft-${form.employeeCode || 'new'}.json`;
    anchor.click();
    URL.revokeObjectURL(url);
  };

  /** «تولید‌خودکار»: a suggestion from the server, never a reservation. */
  const [isGenerating, setGenerating] = React.useState(false);

  /** The manager candidates: ACTIVE employees of this tenant, read once on open. */
  const [managers, setManagers] = React.useState<HrEmployee[]>([]);

  /** The initial-access-level candidates: roles THIS session may assign. */
  const [roles, setRoles] = React.useState<CoreRole[]>([]);

  /** The SSO picker's own search state. */
  const [directoryQuery, setDirectoryQuery] = React.useState('');
  const [directoryResults, setDirectoryResults] = React.useState<DirectoryMember[] | null>(null);
  const [isSearching, setIsSearching] = React.useState(false);
  const [searchError, setSearchError] = React.useState<string | null>(null);
  const [linkedName, setLinkedName] = React.useState<string | null>(null);

  // The manager list needs no extra grant: the whole screen already requires
  // `hr.employees.read`, so the request the form issues is one the caller can make.
  React.useEffect(() => {
    let active = true;
    fetchHrEmployees({ status: 'ACTIVE', pageSize: HR_MAX_PAGE_SIZE })
      .then((page) => {
        if (active) setManagers(page.items);
      })
      .catch(() => {
        // An empty manager select is honest; the field is optional.
        if (active) setManagers([]);
      });
    return () => {
      active = false;
    };
  }, []);

  // The roles list is requested ONLY with the assign grant — a request without it would
  // be a guaranteed 403 (same rule as the catalogue reads above).
  React.useEffect(() => {
    if (!canAssignRoles) return;
    let active = true;
    fetchAssignableRoles()
      .then((data) => {
        if (active) setRoles(data);
      })
      .catch(() => {
        if (active) setRoles([]);
      });
    return () => {
      active = false;
    };
  }, [canAssignRoles]);

  const generateCode = () => {
    if (isGenerating) return;
    setGenerating(true);
    fetchNextHrEmployeeCode()
      .then((suggestion) => setForm((prev) => ({ ...prev, employeeCode: suggestion.employeeCode })))
      .catch((err: unknown) =>
        setLocalError(
          err instanceof Error ? err.message : 'تولید خودکار کد پرسنلی با خطا مواجه شد.',
        ),
      )
      .finally(() => setGenerating(false));
  };

  const searchDirectory = () => {
    const q = directoryQuery.trim();
    if (!canUseDirectory || q.length === 0) return;
    setIsSearching(true);
    setSearchError(null);
    fetchDirectory({ q, limit: 10 })
      .then((result) => {
        // `CreateEmployeeDto.userId` is `@IsUUID('4')`, so a directory row whose id is not
        // a v4 UUID (a seeded identifier, for instance) is offered by Core but UNUSABLE
        // here — filtered out rather than sent and 400'd.
        setDirectoryResults(result.items.filter((member) => UUID_PATTERN.test(member.id)));
      })
      .catch((err: unknown) =>
        setSearchError(
          err instanceof Error ? err.message : 'جستجوی حساب‌های کاربری با خطا مواجه شد.',
        ),
      )
      .finally(() => setIsSearching(false));
  };

  const unitOptions: SelectOption[] = [
    { value: '', label: 'انتخاب واحد سازمانی' },
    ...units.map((unit) => ({ value: unit.id, label: `${unit.name} (${unit.code})` })),
  ];

  // A position belongs to exactly one unit, so the second dropdown offers only the slots
  // that live in the selected unit — a mismatch is refused by the backend anyway.
  const positionOptions: SelectOption[] = [
    { value: '', label: 'انتخاب سمت' },
    ...positions
      .filter(
        (position) =>
          !form.organizationUnitId || position.organizationUnitId === form.organizationUnitId,
      )
      .map((position) => ({ value: position.id, label: `${position.title} (${position.code})` })),
  ];

  const managerOptions: SelectOption[] = [
    { value: '', label: 'بدون مدیر مستقیم' },
    ...managers.map((manager) => ({
      value: manager.id,
      label: `${hrDisplayName(manager.identity, manager.employeeCode)} (${manager.employeeCode})`,
    })),
  ];

  const roleOptions: SelectOption[] = [
    {
      value: '',
      label: canAssignRoles ? 'بدون سطح دسترسی اولیه' : 'نیازمند مجوز admin.roles.assign',
    },
    ...roles.map((role) => ({
      value: role.id,
      label: role.description ? `${role.displayName} (${role.description})` : role.displayName,
    })),
  ];

  const submit = (event: React.FormEvent) => {
    event.preventDefault();

    const employeeCode = form.employeeCode.trim();
    const startDate = form.startDate.trim();
    const userId = form.userId.trim();
    const managerEmployeeId = form.managerEmployeeId.trim();

    if (employeeCode.length === 0) {
      setLocalError('کد پرسنلی الزامی است.');
      return;
    }
    if (!ISO_DATE_PATTERN.test(startDate)) {
      setLocalError('تاریخ شروع همکاری را از تقویم شمسی انتخاب کنید.');
      return;
    }
    if (form.organizationUnitId.length === 0 || form.positionId.length === 0) {
      setLocalError('واحد سازمانی و سمت برای نخستین بازه استخدامی الزامی هستند.');
      return;
    }
    const isCreateMode = form.accountMode === 'create';
    const newEmail = form.newEmail.trim();
    const newPassword = form.newPassword;
    if (isCreateMode) {
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(newEmail)) {
        setLocalError('برای ساخت حساب کاربری، یک ایمیل معتبر وارد کنید.');
        return;
      }
      if (newPassword.length > 0 && newPassword.length < 8) {
        setLocalError('رمز عبور حساب جدید باید حداقل ۸ کاراکتر باشد.');
        return;
      }
    } else if (userId.length > 0 && !UUID_PATTERN.test(userId)) {
      setLocalError('شناسه کاربری هسته باید یک UUID باشد.');
      return;
    }
    const accountWillExist = isCreateMode || userId.length > 0;
    if (form.accessRoleId.length > 0 && !accountWillExist) {
      // A role is granted to a LOGIN, not to a personnel row: without a linked Core
      // identity there is nothing to assign to, and pretending otherwise would create a
      // record whose «سطح دسترسی اولیه» silently never happened.
      setLocalError('برای اعمال سطح دسترسی اولیه، ابتدا حساب کاربری هسته (SSO) را متصل یا بسازید.');
      return;
    }
    if ((form.avatarFile || form.signatureFile) && !accountWillExist) {
      // Photo and signature are stored on the USER account, not the personnel
      // row — without a login there is nothing to attach them to.
      setLocalError('برای ثبت تصویر یا امضای کاربر، ابتدا حساب کاربری هسته (SSO) را متصل یا بسازید.');
      return;
    }
    if (form.nationalCode.trim().length > 0 && !/^\d{10}$/.test(form.nationalCode.trim())) {
      setLocalError('کد ملی باید دقیقاً ۱۰ رقم باشد.');
      return;
    }

    setLocalError(null);
    onSubmit({
      ...form,
      employeeCode,
      startDate,
      userId,
      managerEmployeeId,
      newEmail,
      newPassword,
      nationalCode: form.nationalCode.trim(),
    });
  };

  return (
    <div data-testid="hr-employee-create-form">
        <form onSubmit={submit} className="flex flex-col gap-5">
          {/* Breadcrumb + command header */}
          <div className="flex flex-col gap-2">
            <nav
              className="flex items-center gap-1 text-[11px] text-muted-foreground"
              aria-label="breadcrumb"
            >
              <span className="transition-colors hover:text-primary">سامانه آریا</span>
              <ChevronLeft className="h-3 w-3" aria-hidden="true" />
              <span className="transition-colors hover:text-primary">منابع انسانی</span>
              <ChevronLeft className="h-3 w-3" aria-hidden="true" />
              <span className="transition-colors hover:text-primary">پرسنل و پرونده‌ها</span>
              <ChevronLeft className="h-3 w-3" aria-hidden="true" />
              <span className="font-semibold text-primary">فرم ثبت پرسنل جدید</span>
            </nav>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-col gap-0.5">
                <div className="flex items-center gap-2">
                  <span className="h-7 w-2.5 rounded-full bg-primary" aria-hidden="true" />
                  <h3 className="text-xl font-semibold text-foreground">
                    افزودن و ثبت پرونده پرسنلی جدید
                  </h3>
                  <span
                    data-testid="hr-employee-create-status"
                    className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/10 px-2.5 py-1 text-[11px] font-medium text-emerald-600 dark:text-emerald-400"
                  >
                    <span className="h-2 w-2 animate-pulse rounded-full bg-emerald-500" aria-hidden="true" />
                    امنیت داده‌های منابع انسانی فعال است
                  </span>
                </div>
                <p className="pr-4 text-sm text-muted-foreground">
                  ثبت مشخصات شناسنامه‌ای، اطلاعات اولیه شغلی، جایگاه سازمانی و احراز هویت متمرکز
                  پرسنل در سامانه آریا
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  data-testid="hr-employee-draft-export"
                  onClick={exportDraft}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-muted px-4 py-2 text-[13px] font-medium text-muted-foreground shadow-sm transition-all hover:bg-accent hover:text-foreground"
                >
                  <Download className="h-4 w-4" aria-hidden="true" />
                  <span>خروجی پیش‌نویس</span>
                </button>
                <button
                  type="button"
                  onClick={onCancel}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-accent px-4 py-2 text-[13px] font-medium text-foreground shadow-sm transition-all hover:bg-accent/80"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                  <span>بستن و بازگشت</span>
                </button>
              </div>
            </div>
          </div>

          {/* Section stepper — anchor navigation, click highlights the target */}
          <div className="w-full rounded-xl border border-border bg-card p-2 shadow-sm">
            <div className="grid grid-cols-1 gap-1 md:grid-cols-4">
              {CREATE_STEPS.map((step) => (
                <a
                  key={step.id}
                  href={`#${step.id}`}
                  onClick={() => setActiveStep(step.id)}
                  data-testid={`hr-step-${step.id}`}
                  className={`flex items-center gap-2 rounded-lg p-2 transition-all ${
                    activeStep === step.id
                      ? 'bg-accent text-primary shadow-sm'
                      : 'text-muted-foreground hover:bg-accent/60 hover:text-foreground'
                  }`}
                >
                  <span
                    className={`flex h-8 w-8 items-center justify-center rounded-lg ${
                      activeStep === step.id
                        ? 'bg-primary/20 text-primary'
                        : 'bg-muted text-muted-foreground'
                    }`}
                  >
                    <step.icon className="h-4 w-4" aria-hidden="true" />
                  </span>
                  <span className="flex min-w-0 flex-col">
                    <span
                      className={`text-[10.5px] font-bold ${
                        activeStep === step.id ? 'text-primary' : 'text-muted-foreground'
                      }`}
                    >
                      {step.step}
                    </span>
                    <span className="truncate text-[13px] font-semibold text-foreground">
                      {step.title}
                    </span>
                  </span>
                </a>
              ))}
            </div>
          </div>

          {/* Section 1 — Organizational & job details */}
          <section
            id="section-org"
            className="relative scroll-mt-4 rounded-xl border border-border bg-card p-5 shadow-md"
          >
            <div className="absolute right-0 top-0 h-full w-1.5 rounded-r-xl bg-primary" aria-hidden="true" />
            <div className="mb-5 flex items-center justify-between pb-3">
              <div className="flex items-center gap-2">
                <span className="rounded-lg bg-primary/10 p-2 text-primary">
                  <Briefcase className="h-5 w-5" aria-hidden="true" />
                </span>
                <div>
                  <h4 className="text-base font-semibold text-foreground">
                    اطلاعات سازمانی، پست و قرارداد
                  </h4>
                  <p className="text-xs text-muted-foreground">
                    مشخصات اولیه اداری، جایگاه مصوب و وضعیت احکام استخدام
                  </p>
                </div>
              </div>
              <span className="inline-flex items-center gap-1 rounded bg-muted px-2 py-1 text-[10.5px] text-sky-500">
                <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                بخش الزامی
              </span>
            </div>
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
              {/* کد پرسنلی — with the «تولید‌خودکار» chip on the label row. */}
              <div className="w-full">
                <div className="mb-2 flex items-center justify-between">
                  <label htmlFor="hr-employee-code" className="text-sm font-medium text-foreground">
                    کد پرسنلی<span className="mr-1 text-destructive">*</span>
                  </label>
                  <button
                    type="button"
                    data-testid="hr-employee-code-autogenerate"
                    onClick={generateCode}
                    disabled={isGenerating}
                    className="inline-flex items-center gap-1 text-[11px] font-medium text-primary transition-colors hover:text-primary/80 disabled:opacity-50"
                  >
                    <RefreshCw
                      className={`h-3 w-3 ${isGenerating ? 'animate-spin' : ''}`}
                      aria-hidden="true"
                    />
                    {isGenerating ? 'در حال تولید…' : 'تولید خودکار'}
                  </button>
                </div>
                <Input
                  id="hr-employee-code"
                  name="employeeCode"
                  required
                  placeholder="EMP-1403-1008"
                  icon={<Hash />}
                  dir="ltr"
                  className="text-start font-semibold"
                  value={form.employeeCode}
                  onChange={(event) =>
                    setForm((prev) => ({ ...prev, employeeCode: event.target.value }))
                  }
                />
                <p className="mt-1.5 text-[10.5px] text-muted-foreground">
                  شناسه یکتا مطابق استاندارد کدینگ منابع انسانی
                </p>
              </div>
              <Select
                id="hr-employee-type"
                name="employmentType"
                label="نوع استخدام و همکاری"
                required
                value={form.employmentType}
                options={HR_EMPLOYMENT_TYPES.map((type) => ({
                  value: type,
                  label: hrEmploymentTypeLabel(type),
                }))}
                hint="مبنای محاسبه بیمه، پایه حقوق و مزایا"
                onChange={(event) =>
                  setForm((prev) => ({
                    ...prev,
                    employmentType: event.target.value as HrEmploymentType,
                  }))
                }
              />
              <Input
                id="hr-employee-start-date"
                name="startDate"
                label="تاریخ شروع همکاری (شمسی)"
                required
                type="date"
                placeholder="۱۴۰۵/۰۱/۱۵"
                hint={
                  form.startDate.length > 0 ? (
                    <span data-testid="hr-employee-start-date-dual" dir="rtl">
                      {`${formatJalali(form.startDate)} — میلادی: ${form.startDate}`}
                    </span>
                  ) : (
                    'تاریخ را از تقویم شمسی انتخاب کنید؛ معادل میلادی خودکار ثبت می‌شود.'
                  )
                }
                value={form.startDate}
                onChange={(event) => setForm((prev) => ({ ...prev, startDate: event.target.value }))}
              />
              <div className="w-full">
                <div className="mb-2 flex items-center justify-between">
                  <label htmlFor="hr-employee-unit" className="text-sm font-medium text-foreground">
                    واحد سازمانی / دپارتمان<span className="mr-1 text-destructive">*</span>
                  </label>
                  <Link
                    href="/home/hr/organization"
                    className="inline-flex items-center gap-0.5 text-[11px] text-sky-500 hover:underline"
                  >
                    <Network className="h-3 w-3" aria-hidden="true" />
                    چارت سازمانی
                  </Link>
                </div>
                <Select
                  id="hr-employee-unit"
                  name="organizationUnitId"
                  required
                  value={form.organizationUnitId}
                  options={unitOptions}
                  onChange={(event) =>
                    setForm((prev) => ({
                      ...prev,
                      organizationUnitId: event.target.value,
                      positionId: '',
                    }))
                  }
                />
              </div>
              <Select
                id="hr-employee-position"
                name="positionId"
                label="سمت سازمانی / رده شغلی"
                required
                icon={<ClipboardList />}
                value={form.positionId}
                options={positionOptions}
                onChange={(event) =>
                  setForm((prev) => ({ ...prev, positionId: event.target.value }))
                }
              />
              <Select
                id="hr-employee-manager"
                name="managerEmployeeId"
                label="مدیر مستقیم / سرپرست ارشد (اختیاری)"
                icon={<User />}
                value={form.managerEmployeeId}
                options={managerOptions}
                onChange={(event) =>
                  setForm((prev) => ({ ...prev, managerEmployeeId: event.target.value }))
                }
              />
            </div>
          </section>

          {/* Section 2 — Personal identity */}
          <section
            id="section-identity"
            className="relative scroll-mt-4 rounded-xl border border-border bg-card p-5 shadow-md"
          >
            <div className="absolute right-0 top-0 h-full w-1.5 rounded-r-xl bg-sky-500" aria-hidden="true" />
            <div className="mb-5 flex items-center justify-between pb-3">
              <div className="flex items-center gap-2">
                <span className="rounded-lg bg-sky-500/10 p-2 text-sky-500">
                  <User className="h-5 w-5" aria-hidden="true" />
                </span>
                <div>
                  <h4 className="text-base font-semibold text-foreground">
                    مشخصات هویتی و ثبت احوال
                  </h4>
                  <p className="text-xs text-muted-foreground">
                    اطلاعات پرونده شناسنامه‌ای جهت درج در قرارداد
                  </p>
                </div>
              </div>
              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/10 px-2.5 py-1 text-[10.5px] text-emerald-600 dark:text-emerald-400">
                <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                ثبت اطلاعات هویتی
              </span>
            </div>
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-4">
              <Input
                id="hr-employee-first-name"
                name="firstName"
                label="نام"
                placeholder="مثال: کیانوش"
                value={form.firstName}
                onChange={(event) => setForm((prev) => ({ ...prev, firstName: event.target.value }))}
              />
              <Input
                id="hr-employee-last-name"
                name="lastName"
                label="نام خانوادگی"
                placeholder="مثال: پارسا مهر"
                value={form.lastName}
                onChange={(event) => setForm((prev) => ({ ...prev, lastName: event.target.value }))}
              />
              <Input
                id="hr-employee-father-name"
                name="fatherName"
                label="نام پدر"
                placeholder="مثال: علیرضا"
                value={form.fatherName}
                onChange={(event) =>
                  setForm((prev) => ({ ...prev, fatherName: event.target.value }))
                }
              />
              <Input
                id="hr-employee-mother-name"
                name="motherName"
                label="نام مادر"
                placeholder="مثال: مریم"
                value={form.motherName}
                onChange={(event) =>
                  setForm((prev) => ({ ...prev, motherName: event.target.value }))
                }
              />
              <div className="w-full">
                <div className="mb-2 flex items-center justify-between">
                  <label
                    htmlFor="hr-employee-national-code"
                    className="text-sm font-medium text-foreground"
                  >
                    کد ملی (۱۰ رقم)
                  </label>
                  {/^\d{10}$/.test(form.nationalCode.trim()) && (
                    <span
                      data-testid="hr-employee-national-code-valid"
                      className="inline-flex items-center gap-0.5 text-[10.5px] text-emerald-600 dark:text-emerald-400"
                    >
                      <ShieldCheck className="h-3 w-3" aria-hidden="true" />
                      معتبر
                    </span>
                  )}
                </div>
                <Input
                  id="hr-employee-national-code"
                  name="nationalCode"
                  dir="ltr"
                  className="text-start font-bold tracking-widest"
                  placeholder="0012345678"
                  maxLength={10}
                  hint="۱۰ رقم بدون خط تیره، مطابق شناسنامه و کارت ملی"
                  value={form.nationalCode}
                  onChange={(event) =>
                    setForm((prev) => ({ ...prev, nationalCode: event.target.value }))
                  }
                />
              </div>
              <Input
                id="hr-employee-birth-date"
                name="birthDate"
                label="تاریخ تولد (شمسی)"
                type="date"
                placeholder="۱۳۶۵/۰۵/۱۰"
                hint={
                  form.birthDate.length > 0 ? (
                    <span data-testid="hr-employee-birth-date-dual" dir="rtl">
                      {`${formatJalali(form.birthDate)} — میلادی: ${form.birthDate}`}
                      {ageLabel(form.birthDate) ? ` — ${ageLabel(form.birthDate)}` : ''}
                    </span>
                  ) : (
                    'تاریخ را از تقویم شمسی انتخاب کنید.'
                  )
                }
                value={form.birthDate}
                onChange={(event) => setForm((prev) => ({ ...prev, birthDate: event.target.value }))}
              />
              <Select
                id="hr-employee-marital-status"
                name="maritalStatus"
                label="وضعیت تأهل"
                value={form.maritalStatus}
                options={[
                  { value: '', label: 'انتخاب وضعیت تأهل' },
                  { value: 'SINGLE', label: 'مجرد' },
                  { value: 'MARRIED', label: 'متأهل (دارای حق عائله‌مندی)' },
                  { value: 'DIVORCED', label: 'مطلقه/جدا شده' },
                  { value: 'WIDOWED', label: 'بیوه' },
                ]}
                onChange={(event) =>
                  setForm((prev) => ({
                    ...prev,
                    maritalStatus: event.target.value as CreateForm['maritalStatus'],
                  }))
                }
              />
              <Select
                id="hr-employee-education-degree"
                name="educationDegree"
                label="آخرین مدرک تحصیلی"
                value={form.educationDegree}
                options={[
                  { value: '', label: 'انتخاب مدرک تحصیلی' },
                  { value: 'DIPLOMA', label: 'دیپلم متوسطه' },
                  { value: 'ASSOCIATE', label: 'کاردانی (فوق دیپلم)' },
                  { value: 'BACHELOR', label: 'کار‌شناسی (لیسانس)' },
                  { value: 'MASTER', label: 'کار‌شناسی ارشد (فوق لیسانس)' },
                  { value: 'DOCTORATE', label: 'دکتری تخصصی (PhD)' },
                  { value: 'OTHER', label: 'سایر حالات قانونی' },
                ]}
                onChange={(event) =>
                  setForm((prev) => ({
                    ...prev,
                    educationDegree: event.target.value as CreateForm['educationDegree'],
                  }))
                }
              />
            </div>
          </section>

          {/* Section 3 — Core identity, SSO & access level */}
          <section
            id="section-sso"
            className="relative scroll-mt-4 rounded-xl border border-border bg-card p-5 shadow-md"
          >
            <div className="absolute right-0 top-0 h-full w-1.5 rounded-r-xl bg-emerald-500" aria-hidden="true" />
            <div className="mb-5 flex flex-wrap items-center justify-between gap-2 pb-3">
              <div className="flex items-center gap-2">
                <span className="rounded-lg bg-emerald-500/10 p-2 text-emerald-500">
                  <ShieldCheck className="h-5 w-5" aria-hidden="true" />
                </span>
                <div>
                  <h4 className="text-base font-semibold text-foreground">
                    شناسه کاربری هسته، SSO و سطوح دسترسی
                  </h4>
                  <p className="text-xs text-muted-foreground">
                    اتصال پرونده به سرویس احراز هویت متمرکز و تنظیم نقش‌های پیش‌فرض
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-1.5" role="group" aria-label="حساب کاربری">
                <button
                  type="button"
                  data-testid="hr-employee-account-mode-link"
                  onClick={() => setForm((prev) => ({ ...prev, accountMode: 'link' }))}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-[13px] font-medium shadow-sm transition-all ${
                    form.accountMode === 'link'
                      ? 'bg-sky-600 text-white hover:brightness-110'
                      : 'bg-muted text-muted-foreground hover:bg-accent hover:text-foreground'
                  }`}
                >
                  <Link2 className="h-4 w-4" aria-hidden="true" />
                  <span>اتصال به حساب موجود</span>
                </button>
                <button
                  type="button"
                  data-testid="hr-employee-account-mode-create"
                  onClick={() => setForm((prev) => ({ ...prev, accountMode: 'create' }))}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-[13px] font-medium shadow-sm transition-all ${
                    form.accountMode === 'create'
                      ? 'bg-sky-600 text-white hover:brightness-110'
                      : 'bg-muted text-muted-foreground hover:bg-accent hover:text-foreground'
                  }`}
                >
                  <UserPlus className="h-4 w-4" aria-hidden="true" />
                  <span>ساخت حساب کاربری جدید</span>
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-12">
              {/* Link/create area — 7 cols */}
              <div className="flex flex-col gap-2 lg:col-span-7">
                {form.accountMode === 'link' && (
                  <>
                    <label
                      htmlFor={canUseDirectory ? 'hr-employee-sso-search' : 'hr-employee-user-id'}
                      className="flex items-center justify-between text-sm font-medium text-foreground"
                    >
                      <span>
                        جستجو و اتصال به حساب هویت مرکزی (SSO UPN)
                        <span className="mr-1 text-xs font-normal text-muted-foreground">
                          (اختیاری)
                        </span>
                      </span>
                      <span className="inline-flex items-center gap-1 text-[10.5px] text-emerald-600 dark:text-emerald-400">
                        <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" aria-hidden="true" />
                        ارتباط زنده برقرار است
                      </span>
                    </label>

                    {/* The branch key is WHO SET the id, not whether it is non-empty: keying on
                        `userId` would swap the manual input for the linked chip after the FIRST
                        keystroke and make a typed UUID impossible to finish. */}
                    {linkedName !== null ? (
                      <div
                        data-testid="hr-employee-sso-linked"
                        className="mt-1 flex items-center justify-between rounded-lg bg-muted/60 p-3"
                      >
                        <div className="flex items-center gap-2">
                          <span className="flex h-9 w-9 items-center justify-center rounded-full bg-primary/20 text-xs font-bold text-primary">
                            {linkedName
                              .split(' ')
                              .filter(Boolean)
                              .slice(0, 2)
                              .map((part) => part[0])
                              .join('')}
                          </span>
                          <div className="flex flex-col">
                            <span className="text-[15px] font-semibold text-foreground">
                              {linkedName}
                            </span>
                            <span className="font-mono text-[10.5px] text-muted-foreground" dir="ltr">
                              UID: {form.userId.slice(0, 13)}
                            </span>
                          </div>
                        </div>
                        <div className="flex items-center gap-2">
                          <span className="inline-flex items-center rounded bg-emerald-500/10 px-2 py-0.5 text-[10.5px] font-semibold text-emerald-600 dark:text-emerald-400">
                            تأیید هویت شد
                          </span>
                          <button
                            type="button"
                            data-testid="hr-employee-sso-clear"
                            onClick={() => {
                              setForm((prev) => ({ ...prev, userId: '' }));
                              setLinkedName(null);
                              setDirectoryResults(null);
                              setDirectoryQuery('');
                            }}
                            className="text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
                          >
                            حذف اتصال
                          </button>
                        </div>
                      </div>
                    ) : canUseDirectory ? (
                      <div className="space-y-2">
                        <div className="flex gap-2">
                          <div className="flex-1">
                            <Input
                              id="hr-employee-sso-search"
                              name="directoryQuery"
                              placeholder="جستجو و اتصال به حساب هویت مرکزی..."
                              icon={<Search />}
                              value={directoryQuery}
                              onChange={(event) => setDirectoryQuery(event.target.value)}
                              onKeyDown={(event) => {
                                if (event.key === 'Enter') {
                                  event.preventDefault();
                                  searchDirectory();
                                }
                              }}
                            />
                          </div>
                          <Button
                            type="button"
                            onClick={searchDirectory}
                            disabled={isSearching || directoryQuery.trim().length === 0}
                            className="shrink-0 self-end"
                            data-testid="hr-employee-sso-search-submit"
                          >
                            {isSearching ? 'در حال جستجو…' : 'بررسی انطباق'}
                          </Button>
                        </div>

                        {searchError && (
                          <p role="alert" className="text-xs text-destructive">
                            {searchError}
                          </p>
                        )}

                        {directoryResults && (
                          <div
                            data-testid="hr-employee-sso-results"
                            className="max-h-48 overflow-y-auto rounded-xl border border-border"
                          >
                            {directoryResults.length === 0 ? (
                              <p className="px-3 py-2 text-xs text-muted-foreground">
                                حساب کاربری قابل اتصال با این مشخصات یافت نشد.
                              </p>
                            ) : (
                              <ul className="divide-y divide-border">
                                {directoryResults.map((member) => (
                                  <li key={member.id}>
                                    <button
                                      type="button"
                                      onClick={() => {
                                        const name = [member.firstName, member.lastName]
                                          .filter(Boolean)
                                          .join(' ')
                                          .trim();
                                        setForm((prev) => ({ ...prev, userId: member.id }));
                                        setLinkedName(name.length > 0 ? name : member.email);
                                        setDirectoryResults(null);
                                        setDirectoryQuery('');
                                      }}
                                      data-testid={`hr-employee-sso-option-${member.id}`}
                                      className="flex w-full flex-col gap-0.5 px-3 py-2 text-start transition hover:bg-accent"
                                    >
                                      <span className="text-sm text-foreground">
                                        {[member.firstName, member.lastName]
                                          .filter(Boolean)
                                          .join(' ') || member.email}
                                      </span>
                                      <span
                                        className="text-xs text-muted-foreground"
                                        dir="ltr"
                                      >
                                        {member.email}
                                      </span>
                                    </button>
                                  </li>
                                ))}
                              </ul>
                            )}
                          </div>
                        )}
                      </div>
                    ) : (
                      <>
                        <Input
                          id="hr-employee-user-id"
                          name="userId"
                          icon={<Link2 />}
                          dir="ltr"
                          className="text-start"
                          value={form.userId}
                          onChange={(event) =>
                            setForm((prev) => ({ ...prev, userId: event.target.value }))
                          }
                        />
                        <p className="mt-1.5 text-xs text-muted-foreground">
                          برای جستجوی فهرست کاربران به مجوز admin.users.read نیاز دارید؛ شناسه را
                          می‌توانید دستی وارد کنید.
                        </p>
                      </>
                    )}
                  </>
                )}

                {form.accountMode === 'create' && (
                  <div className="grid gap-4 sm:grid-cols-2">
                    <Input
                      id="hr-employee-new-email"
                      name="newEmail"
                      label="ایمیل حساب کاربری"
                      required
                      type="email"
                      dir="ltr"
                      className="text-start"
                      placeholder="user@example.com"
                      value={form.newEmail}
                      onChange={(event) =>
                        setForm((prev) => ({ ...prev, newEmail: event.target.value }))
                      }
                    />
                    <Input
                      id="hr-employee-new-password"
                      name="newPassword"
                      label="رمز عبور اولیه"
                      type="text"
                      dir="ltr"
                      className="text-start"
                      placeholder="خالی = تولید خودکار"
                      hint="در صورت خالی‌ماندن، رمز موقت خودکار ساخته و پس از ثبت نمایش داده می‌شود."
                      value={form.newPassword}
                      onChange={(event) =>
                        setForm((prev) => ({ ...prev, newPassword: event.target.value }))
                      }
                    />
                  </div>
                )}

                {/* Profile assets for the linked user — captured here at registration
                    and written to the USER account (avatar) / correspondence
                    signature store after the personnel record exists. */}
                {(UUID_PATTERN.test(form.userId) || form.accountMode === 'create') && (
                  <div className="mt-2 grid gap-4 sm:grid-cols-2">
                    <div className="w-full">
                      <label
                        htmlFor="hr-employee-avatar"
                        className="mb-2 block text-sm font-medium text-foreground"
                      >
                        تصویر کاربر
                        <span className="mr-1 text-xs font-normal text-muted-foreground">
                          (اختیاری)
                        </span>
                      </label>
                      <label
                        htmlFor="hr-employee-avatar"
                        className="flex cursor-pointer items-center justify-between gap-2 rounded-xl border border-dashed border-border bg-muted/30 px-3 py-2 text-sm text-muted-foreground transition hover:border-primary/40 hover:bg-muted/50"
                      >
                        <span className="flex items-center gap-2 truncate">
                          <ImageIcon className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
                          <span className="truncate" dir="auto">
                            {form.avatarFile ? form.avatarFile.name : 'انتخاب تصویر پروفایل…'}
                          </span>
                        </span>
                        {form.avatarFile && (
                          <button
                            type="button"
                            data-testid="hr-employee-avatar-clear"
                            onClick={(event) => {
                              event.preventDefault();
                              setForm((prev) => ({ ...prev, avatarFile: null }));
                            }}
                            className="shrink-0 text-xs underline-offset-2 hover:text-foreground hover:underline"
                          >
                            حذف
                          </button>
                        )}
                      </label>
                      <input
                        id="hr-employee-avatar"
                        name="avatarFile"
                        type="file"
                        accept="image/png,image/jpeg,image/webp,image/gif"
                        className="sr-only"
                        data-testid="hr-employee-avatar"
                        onChange={(event) =>
                          setForm((prev) => ({
                            ...prev,
                            avatarFile: event.target.files?.[0] ?? null,
                          }))
                        }
                      />
                      <p className="mt-1.5 text-xs text-muted-foreground">
                        روی حساب کاربری متصل ذخیره می‌شود (PNG، JPG، WEBP یا GIF تا ۱۰ مگابایت).
                      </p>
                    </div>
                    <div className="w-full">
                      <label
                        htmlFor="hr-employee-signature"
                        className="mb-2 block text-sm font-medium text-foreground"
                      >
                        امضای کاربر
                        <span className="mr-1 text-xs font-normal text-muted-foreground">
                          (اختیاری)
                        </span>
                      </label>
                      <label
                        htmlFor="hr-employee-signature"
                        className="flex cursor-pointer items-center justify-between gap-2 rounded-xl border border-dashed border-border bg-muted/30 px-3 py-2 text-sm text-muted-foreground transition hover:border-primary/40 hover:bg-muted/50"
                      >
                        <span className="flex items-center gap-2 truncate">
                          <PenLine className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
                          <span className="truncate" dir="auto">
                            {form.signatureFile ? form.signatureFile.name : 'انتخاب فایل امضا…'}
                          </span>
                        </span>
                        {form.signatureFile && (
                          <button
                            type="button"
                            data-testid="hr-employee-signature-clear"
                            onClick={(event) => {
                              event.preventDefault();
                              setForm((prev) => ({ ...prev, signatureFile: null }));
                            }}
                            className="shrink-0 text-xs underline-offset-2 hover:text-foreground hover:underline"
                          >
                            حذف
                          </button>
                        )}
                      </label>
                      <input
                        id="hr-employee-signature"
                        name="signatureFile"
                        type="file"
                        accept="image/png,image/jpeg,image/webp,image/gif"
                        className="sr-only"
                        data-testid="hr-employee-signature"
                        onChange={(event) =>
                          setForm((prev) => ({
                            ...prev,
                            signatureFile: event.target.files?.[0] ?? null,
                          }))
                        }
                      />
                      <p className="mt-1.5 text-xs text-muted-foreground">
                        در پیش‌نمایش نامه‌ها نمایش داده شده و هنگام ارسال مکاتبات به نامه الصاق
                        می‌شود.
                      </p>
                    </div>
                  </div>
                )}
              </div>

              {/* Access level — 5 cols */}
              <div className="flex flex-col gap-2 lg:col-span-5">
                <Select
                  id="hr-employee-access-level"
                  name="accessRoleId"
                  label="سطح دسترسی اولیه سامانه آریا"
                  icon={<ShieldCheck />}
                  disabled={!canAssignRoles}
                  value={form.accessRoleId}
                  options={roleOptions}
                  onChange={(event) =>
                    setForm((prev) => ({ ...prev, accessRoleId: event.target.value }))
                  }
                />
                <p className="text-[10.5px] leading-5 text-muted-foreground">
                  {canAssignRoles
                    ? 'پس از تکمیل پرونده، این نقش به حساب کاربری متصل‌شده اعطا می‌شود؛ دعوت‌نامه فعال‌سازی رمز عبور به ایمیل سازمانی ارسال خواهد شد.'
                    : 'برای انتخاب سطح دسترسی اولیه به مجوز admin.roles.assign نیاز دارید.'}
                </p>
              </div>
            </div>
          </section>

          {/* Section 4 — Contact & residence */}
          <section
            id="section-contact"
            className="relative scroll-mt-4 rounded-xl border border-border bg-card p-5 shadow-md"
          >
            <div className="absolute right-0 top-0 h-full w-1.5 rounded-r-xl bg-slate-400" aria-hidden="true" />
            <div className="mb-5 flex items-center justify-between pb-3">
              <div className="flex items-center gap-2">
                <span className="rounded-lg bg-muted p-2 text-foreground">
                  <Phone className="h-5 w-5" aria-hidden="true" />
                </span>
                <div>
                  <h4 className="text-base font-semibold text-foreground">
                    اطلاعات تماس، ارتباطات و محل سکونت
                  </h4>
                  <p className="text-xs text-muted-foreground">
                    شماره‌های ضروری تماس سازمانی و نشانی جهت ارسال مکاتبات رسمی
                  </p>
                </div>
              </div>
            </div>
            <div className="mb-4 grid grid-cols-1 gap-4 md:grid-cols-2">
              <Input
                id="hr-employee-phone-mobile"
                name="phoneMobile"
                label="تلفن همراه (ارتباط با سامانه پیامکی)"
                dir="ltr"
                className="text-start"
                placeholder="09121234567"
                icon={<Phone />}
                hint="جهت دریافت کدهای امنیتی ورود و اعلانات کارکرد"
                value={form.phoneMobile}
                onChange={(event) =>
                  setForm((prev) => ({ ...prev, phoneMobile: event.target.value }))
                }
              />
              <Input
                id="hr-employee-phone-landline"
                name="phoneLandline"
                label="تلفن ثابت منزل یا محل اقامت"
                dir="ltr"
                className="text-start"
                placeholder="021-22334455"
                icon={<Phone />}
                hint="همراه با پیش‌شماره شهرستان"
                value={form.phoneLandline}
                onChange={(event) =>
                  setForm((prev) => ({ ...prev, phoneLandline: event.target.value }))
                }
              />
            </div>
            <div className="w-full">
              <div className="mb-2 flex items-center justify-between">
                <label
                  htmlFor="hr-employee-home-address"
                  className="text-sm font-medium text-foreground"
                >
                  آدرس دقیق منزل و کد پستی ده‌رقمی
                </label>
                <span className="text-[10.5px] text-muted-foreground">
                  {form.homeAddress.length.toLocaleString('fa-IR')}/۲۵۰ کاراکتر
                </span>
              </div>
              <textarea
                id="hr-employee-home-address"
                name="homeAddress"
                rows={3}
                maxLength={250}
                placeholder="استان، شهر، خیابان اصلی، کوچه، پلاک، طبقه و کد پستی معتبر..."
                className="w-full resize-none rounded-lg border border-border bg-muted/40 p-3 text-sm text-foreground shadow-sm placeholder:text-muted-foreground focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary"
                value={form.homeAddress}
                onChange={(event) =>
                  setForm((prev) => ({ ...prev, homeAddress: event.target.value }))
                }
              />
            </div>
          </section>

          {(localError ?? error) && <HrNotice tone="error" message={localError ?? error ?? ''} />}
          {draftNote && (
            <p
              data-testid="hr-employee-draft-note"
              className="text-xs text-emerald-600 dark:text-emerald-400"
              role="status"
            >
              {draftNote}
            </p>
          )}

          {/* Sticky bottom action bar */}
          <div className="sticky bottom-0 z-10 -mx-1 rounded-xl border border-border bg-card/95 px-4 py-3 shadow-[0_-4px_24px_rgba(0,0,0,0.15)] backdrop-blur-xl">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="flex items-start gap-2 text-xs text-muted-foreground">
                <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" aria-hidden="true" />
                <span>
                  پس از ثبت اولیه، پرونده با وضعیت{' '}
                  <strong className="text-emerald-600 dark:text-emerald-400">«فعال»</strong> ایجاد
                  می‌شود؛ سوابق استخدامی و تغییرات بعدی در تاریخچه پرونده ذخیره خواهد شد.
                </span>
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  onClick={onCancel}
                  disabled={isSaving}
                  className="bg-muted text-muted-foreground hover:bg-accent hover:text-foreground"
                >
                  انصراف
                </Button>
                <Button
                  type="button"
                  onClick={saveDraft}
                  disabled={isSaving}
                  data-testid="hr-employee-draft-save"
                  className="bg-accent text-foreground hover:bg-accent/80"
                >
                  <Download className="h-4 w-4" aria-hidden="true" />
                  ذخیره به عنوان پیش‌نویس
                </Button>
                <Button type="submit" disabled={isSaving} data-testid="hr-employee-create-submit">
                  <UserPlus className="h-4 w-4" aria-hidden="true" />
                  {isSaving ? 'در حال اعتبار‌سنجی و ثبت نهایی…' : 'ذخیره و ثبت پرونده پرسنلی'}
                </Button>
              </div>
            </div>
          </div>
        </form>
    </div>
  );
}

/* ------------------------------------------------------------------------- */
/* The view                                                                   */
/* ------------------------------------------------------------------------- */

/**
 * The personnel directory.
 *
 * FILTER CHANGES AND PAGE CHANGES ARE ONE PIECE OF STATE (`query`). Keeping the page
 * number in a separate `useState` is the classic way to fetch page 3 of the PREVIOUS
 * filter while the screen already shows the new one: here, every filter change replaces
 * the whole query and resets the page to 1 in the same update.
 */
export function HrEmployeesView() {
  const { permissions, isLoading: isPermissionsLoading } = useCorePermissions(true);

  const canRead = permissions.includes(EMPLOYEES_READ);
  const canManage = permissions.includes(EMPLOYEES_MANAGE);
  const canReadOrganization = permissions.includes(ORGANIZATION_READ);
  const canReadPositions = permissions.includes(POSITIONS_READ);
  const canUseDirectory = permissions.includes(USERS_READ);
  const canAssignRoles = permissions.includes(ROLES_ASSIGN);

  /*
   * `/home/hr/employees?linked=unlinked` — the dashboard's «پرونده‌های فاقد حساب» event
   * lands here with the account filter already applied. The value is read INSIDE the lazy
   * state initializer (guarded for SSR), so the param is honoured from the first paint
   * without a post-mount setState.
   */
  const [query, setQuery] = React.useState<{ filters: Filters; page: number; pageSize: number }>(
    () => {
      const unlinked =
        typeof window !== 'undefined' &&
        new URLSearchParams(window.location.search).get('linked') === 'unlinked';
      return {
        filters: unlinked ? { ...EMPTY_FILTERS, linked: 'unlinked' } : EMPTY_FILTERS,
        page: 1,
        pageSize: HR_DEFAULT_PAGE_SIZE,
      };
    },
  );
  const [searchInput, setSearchInput] = React.useState('');

  const [items, setItems] = React.useState<HrEmployee[]>([]);
  const [total, setTotal] = React.useState(0);
  const [isLoading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  const [status, setStatus] = React.useState<number | null>(null);

  const { token: reloadToken, reload: reloadList } = useReloadToken(setLoading, setError);
  const reload = () => {
    reloadList();
    setStatus(null);
  };

  // A query change is a NEW read: re-arm the register in the same commit the
  // change commits (the removed in-effect setters used to arm one render
  // later). The comparison is field-wise — `applyFilter` and the unit cascade
  // below mint fresh objects even for no-op selects, and arming without a
  // following fetch would strand the spinner. The fields mirror the register
  // effect's dependency list, and that effect early-returns on unsettled
  // permissions without touching state, so no arm is needed for the gate
  // transition. The debounce path changes `query` from a timer (`setQuery`
  // inside `setTimeout`), so no event handler can arm it there, and an
  // effect-body setter is barred by `react-hooks/set-state-in-effect`.
  const [prevQuery, setPrevQuery] = React.useState(query);
  const queryInputsChanged =
    prevQuery.page !== query.page ||
    prevQuery.pageSize !== query.pageSize ||
    prevQuery.filters.search !== query.filters.search ||
    prevQuery.filters.status !== query.filters.status ||
    prevQuery.filters.organizationUnitId !== query.filters.organizationUnitId ||
    prevQuery.filters.positionId !== query.filters.positionId ||
    prevQuery.filters.linked !== query.filters.linked;
  if (queryInputsChanged) {
    setPrevQuery(query);
    setLoading(true);
    setError(null);
    setStatus(null);
  }

  const [units, setUnits] = React.useState<HrOrganizationUnit[]>([]);
  const [positions, setPositions] = React.useState<HrPosition[]>([]);
  const [summary, setSummary] = React.useState<HrEmployeeSummary | null>(null);

  /*
   * `/home/hr/employees?new=1` — the dashboard's «ثبت پرونده جدید» lands here with the
   * create form already open. The flag is read in the lazy initializer (guarded for SSR),
   * so the form is visible on the first paint.
   */
  const [isFormOpen, setFormOpen] = React.useState(
    () =>
      typeof window !== 'undefined' &&
      new URLSearchParams(window.location.search).get('new') === '1',
  );
  const [isSaving, setSaving] = React.useState(false);
  const [formError, setFormError] = React.useState<string | null>(null);
  /**
   * A completed mutation's own verdict. The TONE travels with the message because some
   * outcomes are partial (the employee exists, the role grant failed) and rendering a
   * refusal as a success would tell the operator nothing is left to do.
   */
  const [notice, setNotice] = React.useState<{ tone: 'ok' | 'error'; message: string } | null>(
    null,
  );

  const [hiddenColumns, setHiddenColumns] = React.useState<Set<ColumnKey>>(new Set());
  const [selected, setSelected] = React.useState<Set<string>>(new Set());
  const [isImportOpen, setImportOpen] = React.useState(false);
  const [isExporting, setExporting] = React.useState(false);

  /** A filter change is a NEW query, never a new page of the old one. */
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
    setQuery((prev) => ({ ...prev, filters: { ...prev.filters, [key]: value }, page: 1 }));
  };

  const clearFilters = () => {
    if (hasFilters || query.page !== 1) {
      setLoading(true);
      setError(null);
      setStatus(null);
    }
    setSearchInput('');
    setQuery((prev) => ({ ...prev, filters: EMPTY_FILTERS, page: 1 }));
  };

  // Typing does not fire a request per keystroke.
  React.useEffect(() => {
    const handle = setTimeout(() => {
      setQuery((prev) =>
        prev.filters.search === searchInput
          ? prev
          : { ...prev, filters: { ...prev.filters, search: searchInput }, page: 1 },
      );
    }, SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(handle);
  }, [searchInput]);

  // The catalogues. NO request without the matching read permission: a picker that
  // 403s is worse than a picker that says why it is empty.
  React.useEffect(() => {
    if (isPermissionsLoading) return;

    let active = true;
    const reads: Array<Promise<void>> = [];

    if (canReadOrganization) {
      reads.push(
        fetchHrUnits({ pageSize: HR_MAX_PAGE_SIZE, status: 'ACTIVE' })
          .then((page) => {
            if (active) setUnits(page.items);
          })
          .catch(() => {
            if (active) setUnits([]);
          }),
      );
    }

    if (canReadPositions) {
      reads.push(
        fetchHrPositions({ pageSize: HR_MAX_PAGE_SIZE, status: 'ACTIVE' })
          .then((page) => {
            if (active) setPositions(page.items);
          })
          .catch(() => {
            if (active) setPositions([]);
          }),
      );
    }

    void Promise.all(reads);

    return () => {
      active = false;
    };
  }, [isPermissionsLoading, canReadOrganization, canReadPositions, reloadToken]);

  // The KPI strip fails soft: a missing summary must not block the list below it.
  React.useEffect(() => {
    if (isPermissionsLoading || !canRead) return;
    let active = true;
    fetchHrEmployeeSummary()
      .then((data) => {
        if (active) setSummary(data);
      })
      .catch(() => {
        if (active) setSummary(null);
      });
    return () => {
      active = false;
    };
  }, [isPermissionsLoading, canRead, reloadToken]);

  React.useEffect(() => {
    if (isPermissionsLoading || !canRead) return;

    let active = true;

    fetchHrEmployees({
      search: query.filters.search,
      status: orUndefined(query.filters.status) as HrEmployeeStatus | undefined,
      organizationUnitId: orUndefined(query.filters.organizationUnitId),
      positionId: orUndefined(query.filters.positionId),
      linked:
        query.filters.linked === ''
          ? undefined
          : query.filters.linked === 'linked',
      page: query.page,
      pageSize: query.pageSize,
    })
      .then((result) => {
        if (!active) return;
        setItems(result.items);
        setTotal(result.total);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (!active) return;
        setItems([]);
        setTotal(0);
        setError(err instanceof Error ? err.message : 'دریافت فهرست کارکنان با خطا مواجه شد.');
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
    query.filters.organizationUnitId,
    query.filters.positionId,
    query.filters.linked,
    query.page,
    query.pageSize,
    reloadToken,
  ]);

  const handleCreate = (form: CreateForm) => {
    setSaving(true);
    setFormError(null);

    const registerPersonnel = (resolvedUserId: string, temporaryPassword?: string) => {
    // The payload is EXACTLY the fields the API declares, with `managerEmployeeId` /
    // `userId` OMITTED rather than sent empty — an absent optional field is absence.
    // `accessRoleId` is deliberately NOT in this payload: HR owns no roles, so the grant
    // is a SEPARATE Core call below, made only after the personnel record exists.
    createHrEmployee({
      employeeCode: form.employeeCode,
      employmentType: form.employmentType,
      startDate: form.startDate,
      organizationUnitId: form.organizationUnitId,
      positionId: form.positionId,
      ...(form.managerEmployeeId.length > 0 ? { managerEmployeeId: form.managerEmployeeId } : {}),
      ...(resolvedUserId.length > 0 ? { userId: resolvedUserId } : {}),
      ...({ firstName: form.firstName, lastName: form.lastName, fatherName: form.fatherName,
            motherName: form.motherName, birthDate: form.birthDate, nationalCode: form.nationalCode,
            phoneLandline: form.phoneLandline, phoneMobile: form.phoneMobile,
            homeAddress: form.homeAddress,
            ...(form.maritalStatus ? { maritalStatus: form.maritalStatus } : {}),
            ...(form.educationDegree ? { educationDegree: form.educationDegree } : {}) }),
    })
      .then((created) => {
        // Follow-up writes that attach to the LOGIN, not the personnel row:
        // the initial role grant, the avatar, and the correspondence
        // signature. Each is a separate privileged call — run them all and
        // report failures individually rather than hiding a partial success.
        const followUps: Array<{ label: string; run: () => Promise<unknown> }> = [];
        if (form.accessRoleId.length > 0 && resolvedUserId.length > 0) {
          followUps.push({
            label: 'اعطای سطح دسترسی اولیه',
            run: () => assignCoreRole(resolvedUserId, form.accessRoleId),
          });
        }
        if (resolvedUserId.length > 0 && form.avatarFile) {
          followUps.push({
            label: 'ثبت تصویر کاربر',
            run: () => uploadUserAvatar(resolvedUserId, form.avatarFile as File),
          });
        }
        if (resolvedUserId.length > 0 && form.signatureFile) {
          followUps.push({
            label: 'ثبت امضای کاربر',
            run: () => uploadUserSignature(resolvedUserId, form.signatureFile as File),
          });
        }

        const tempPasswordNote = temporaryPassword
          ? ` رمز موقت حساب: ${temporaryPassword}`
          : '';

        if (followUps.length === 0) {
          setSaving(false);
          setFormOpen(false);
          setNotice({
            tone: 'ok',
            message: `پرونده ${created.employeeCode} ثبت شد.${tempPasswordNote}`,
          });
          reload();
          return;
        }

        return Promise.all(
          followUps.map((followUp) =>
            followUp
              .run()
              .then(() => null)
              .catch(
                (err: unknown) =>
                  `${followUp.label} ناموفق بود: ` +
                  (err instanceof Error ? err.message : 'خطای ناشناخته'),
              ),
          ),
        )
          .then((failures) => {
            const failed = failures.filter((failure): failure is string => failure !== null);
            // The employee EXISTS at this point; hiding that behind a follow-up
            // failure would send the operator to re-create a duplicate.
            if (failed.length > 0) {
              setNotice({
                tone: 'error',
                message: `پرونده ${created.employeeCode} ثبت شد، اما ${failed.join('؛ ')}.`,
              });
              return;
            }
            const suffix =
              (form.accessRoleId.length > 0 && resolvedUserId.length > 0
                ? ' و سطح دسترسی اولیه اعمال گردید'
                : '') +
              (resolvedUserId.length > 0 && form.avatarFile ? ' و تصویر کاربر ثبت شد' : '') +
              (resolvedUserId.length > 0 && form.signatureFile ? ' و امضای کاربر ثبت شد' : '');
            setNotice({
              tone: 'ok',
              message: `پرونده ${created.employeeCode} ثبت شد${suffix}.${tempPasswordNote}`,
            });
          })
          .finally(() => {
            setSaving(false);
            setFormOpen(false);
            reload();
          });
      })
      .catch((err: unknown) => {
        setSaving(false);
        setFormError(err instanceof Error ? err.message : 'ثبت پرونده پرسنلی با خطا مواجه شد.');
      });
    };

    // "ساخت حساب کاربری جدید": provision the login FIRST (POST /users) — the
    // employee record then links the returned id, and the photo/signature
    // follow-ups attach to it as usual.
    if (form.accountMode === 'create') {
      createUserAccount({
        email: form.newEmail,
        ...(form.newPassword.length > 0 ? { password: form.newPassword } : {}),
        ...(form.firstName.trim().length > 0 ? { firstName: form.firstName.trim() } : {}),
        ...(form.lastName.trim().length > 0 ? { lastName: form.lastName.trim() } : {}),
        ...(form.phoneMobile.trim().length > 0 ? { phone: form.phoneMobile.trim() } : {}),
      })
        .then((created) => registerPersonnel(created.user.id, created.temporaryPassword))
        .catch((err: unknown) => {
          setSaving(false);
          setFormError(
            err instanceof Error ? err.message : 'ساخت حساب کاربری با خطا مواجه شد.'
          );
        });
      return;
    }

    registerPersonnel(form.userId);
  };

  const handleExport = () => {
    setExporting(true);
    downloadHrEmployeesXlsx({
      search: query.filters.search,
      status: orUndefined(query.filters.status) as HrEmployeeStatus | undefined,
      organizationUnitId: orUndefined(query.filters.organizationUnitId),
      positionId: orUndefined(query.filters.positionId),
      linked:
        query.filters.linked === ''
          ? undefined
          : query.filters.linked === 'linked',
    })
      .then((blob) => {
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement('a');
        anchor.href = url;
        anchor.download = 'employees.xlsx';
        anchor.click();
        URL.revokeObjectURL(url);
      })
      .catch((err: unknown) => {
        setError(err instanceof Error ? err.message : 'دریافت خروجی اکسل با خطا مواجه شد.');
      })
      .finally(() => setExporting(false));
  };

  const handleImport = (rows: HrEmployeeImportRow[]) => {
    setSaving(true);
    importHrEmployees(rows)
      .then((report) => {
        setSaving(false);
        setImportOpen(false);
        setNotice(
          report.failed === 0
            ? {
                tone: 'ok' as const,
                message: `بار‌گذاری گروهی کامل شد — ${fa(report.created)} پرونده ثبت شد.`,
              }
            : {
                tone: 'error' as const,
                message:
                  `${fa(report.created)} پرونده ثبت شد، ${fa(report.failed)} ردیف رد شد: ` +
                  report.results
                    .filter((r) => !r.ok)
                    .map((r) => `ردیف ${fa(r.row)} (${r.employeeCode}): ${r.message}`)
                    .join(' | '),
              },
        );
        reload();
      })
      .catch((err: unknown) => {
        setSaving(false);
        setImportOpen(false);
        setError(err instanceof Error ? err.message : 'بار‌گذاری گروهی با خطا مواجه شد.');
      });
  };

  const pageCount = Math.max(1, Math.ceil(total / query.pageSize));
  const hasFilters =
    query.filters.search.trim().length > 0 ||
    query.filters.status.length > 0 ||
    query.filters.organizationUnitId.length > 0 ||
    query.filters.positionId.length > 0 ||
    query.filters.linked.length > 0;

  const activeChips: Array<{ key: keyof Filters; label: string }> = [];
  if (query.filters.search.trim()) activeChips.push({ key: 'search', label: `جستجو: ${query.filters.search}` });
  if (query.filters.organizationUnitId) {
    const name = units.find((u) => u.id === query.filters.organizationUnitId)?.name ?? 'واحد';
    activeChips.push({ key: 'organizationUnitId', label: `واحد: ${name}` });
  }
  if (query.filters.positionId) {
    const title = positions.find((p) => p.id === query.filters.positionId)?.title ?? 'سمت';
    activeChips.push({ key: 'positionId', label: `سمت: ${title}` });
  }
  if (query.filters.status) {
    activeChips.push({ key: 'status', label: `وضعیت: ${hrEmployeeStatusLabel(query.filters.status)}` });
  }
  if (query.filters.linked) {
    activeChips.push({
      key: 'linked',
      label: query.filters.linked === 'linked' ? 'حساب کاربری: متصل' : 'حساب کاربری: فاقد حساب',
    });
  }

  const statusOptions: SelectOption[] = [
    { value: '', label: 'وضعیت شغلی (همه)' },
    { value: 'ACTIVE', label: hrEmployeeStatusLabel('ACTIVE') },
    { value: 'INACTIVE', label: hrEmployeeStatusLabel('INACTIVE') },
    { value: 'TERMINATED', label: hrEmployeeStatusLabel('TERMINATED') },
  ];

  const unitFilterOptions: SelectOption[] = [
    { value: '', label: 'واحد سازمانی (همه)' },
    ...units.map((unit) => ({ value: unit.id, label: unit.name })),
  ];

  const positionFilterOptions: SelectOption[] = [
    { value: '', label: 'سمت و رده شغلی (همه)' },
    ...positions
      .filter(
        (position) =>
          !query.filters.organizationUnitId ||
          position.organizationUnitId === query.filters.organizationUnitId,
      )
      .map((position) => ({ value: position.id, label: position.title })),
  ];

  const accountOptions: SelectOption[] = [
    { value: '', label: 'حساب کاربری سامانه' },
    { value: 'linked', label: 'متصل (دارای حساب)' },
    { value: 'unlinked', label: 'فاقد حساب' },
  ];

  const toggleColumn = (key: ColumnKey) => {
    setHiddenColumns((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const isVisible = (key: ColumnKey) => !hiddenColumns.has(key);

  const allSelected = items.length > 0 && items.every((e) => selected.has(e.id));
  const toggleAll = () => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (allSelected) items.forEach((e) => next.delete(e.id));
      else items.forEach((e) => next.add(e.id));
      return next;
    });
  };
  const toggleRow = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  if (isPermissionsLoading) return <CoreLoading lines={5} />;

  // A server-side 403 replaces the WHOLE surface (platform rule: no access → no partial UI).
  if (error && status === 403) {
    return <CoreForbidden message={error} />;
  }

  if (!canRead) {
    return (
      <CoreForbidden message="برای مشاهده پرونده‌های پرسنلی به مجوز hr.employees.read نیاز دارید." />
    );
  }

  /** The create form needs both catalogues, and it says so instead of showing empty lists. */
  const canCreate = canManage && canReadOrganization && canReadPositions;

  const linkRatio =
    summary && summary.total > 0 ? Math.round((summary.linkedAccounts / summary.total) * 100) : null;
  const hiredThisMonth = summary?.monthlyHires[summary.monthlyHires.length - 1] ?? 0;
  const firstRow = total === 0 ? 0 : (query.page - 1) * query.pageSize + 1;
  const lastRow = Math.min(total, query.page * query.pageSize);

  // Page pills: current page ±2, first and last always, «…» for the gaps.
  const pagePills = (() => {
    const pages: Array<number | 'gap'> = [];
    for (let p = 1; p <= pageCount; p += 1) {
      if (p === 1 || p === pageCount || Math.abs(p - query.page) <= 2) pages.push(p);
      else if (pages[pages.length - 1] !== 'gap') pages.push('gap');
    }
    return pages;
  })();

  return (
    <div data-testid="hr-employees">
      <HrPageHeading
        title="مدیریت پرونده‌های پرسنلی"
        description="پرونده پرسنلی، ساختار سازمانی، قرارداد‌ها و سمت جاری هر همکار"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <ColumnSettings hidden={hiddenColumns} onToggle={toggleColumn} />
            {canManage && (
              <button
                type="button"
                data-testid="hr-employee-import-open"
                disabled={!canCreate}
                onClick={() => setImportOpen(true)}
                className="flex items-center gap-2 rounded-xl border border-border px-3 py-2 text-xs font-medium text-muted-foreground transition hover:bg-secondary hover:text-foreground disabled:opacity-50"
              >
                <Upload className="h-4 w-4" aria-hidden="true" />
                بار‌گذاری گروهی
              </button>
            )}
            <button
              type="button"
              data-testid="hr-employee-export"
              disabled={isExporting}
              onClick={handleExport}
              className="flex items-center gap-2 rounded-xl border border-border px-3 py-2 text-xs font-medium text-muted-foreground transition hover:bg-secondary hover:text-foreground disabled:opacity-50"
            >
              <Download className="h-4 w-4" aria-hidden="true" />
              {isExporting ? 'در حال ساخت...' : 'خروجی اکسل'}
            </button>
            {canManage && (
              <Button
                type="button"
                data-testid="hr-employee-create-open"
                disabled={!canCreate}
                onClick={() => {
                  setFormError(null);
                  setNotice(null);
                  setFormOpen((open) => !open);
                }}
              >
                <UserPlus className="h-4 w-4" aria-hidden="true" />
                {isFormOpen ? 'بستن فرم' : 'افزودن کارمند جدید'}
              </Button>
            )}
          </div>
        }
      />

      {canManage && !canCreate && (
        <HrNotice
          tone="error"
          message="برای ثبت پرونده جدید، مجوز خواندن چارت سازمانی (hr.organization.read) و سمت‌ها (hr.positions.read) نیز لازم است."
        />
      )}

      {notice && <HrNotice tone={notice.tone} message={notice.message} />}

      {isFormOpen && canCreate && (
        <div className="mb-6">
          <CreateEmployeeForm
            units={units}
            positions={positions}
            isSaving={isSaving}
            error={formError}
            canUseDirectory={canUseDirectory}
            canAssignRoles={canAssignRoles}
            onCancel={() => setFormOpen(false)}
            onSubmit={handleCreate}
          />
        </div>
      )}

      {/* KPI strip — every number is the server's own count, not a derived guess. */}
      {summary && (
        <div className="mb-5 grid gap-4 sm:grid-cols-2 xl:grid-cols-4" data-testid="hr-employee-kpis">
          <KpiCard
            icon={<Users className="h-5 w-5" aria-hidden="true" />}
            label="کل پرسنل ثبت‌شده"
            value={fa(summary.total)}
            suffix="نفر"
            footer={
              <div className="flex items-center justify-between">
                <span className="inline-flex items-center gap-1 text-xs text-emerald-600 dark:text-emerald-400">
                  <TrendingUp className="h-3.5 w-3.5" aria-hidden="true" />+{fa(hiredThisMonth)} نفر در
                  ماه جاری
                </span>
                <Sparkline series={summary.monthlyHires} />
              </div>
            }
          />
          <KpiCard
            icon={<ShieldCheck className="h-5 w-5" aria-hidden="true" />}
            iconTone="bg-emerald-500/10 text-emerald-500"
            label="حساب‌های فعال سامانه"
            value={fa(summary.linkedAccounts)}
            suffix="کاربر SSO"
            footer={
              <div>
                <div className="mb-1.5 flex items-center justify-between text-xs">
                  <span className="text-muted-foreground">
                    {linkRatio !== null ? `${fa(linkRatio)}٪ ضریب اتصال و امنیت` : 'ضریب اتصال نامشخص'}
                  </span>
                  <span className="text-emerald-600 dark:text-emerald-400">
                    {fa(summary.missingAccounts)} کاربر بدون دسترسی
                  </span>
                </div>
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                  <div
                    className="h-full rounded-full bg-emerald-500"
                    style={{ width: `${linkRatio ?? 0}%` }}
                  />
                </div>
              </div>
            }
          />
          <KpiCard
            icon={<Building2 className="h-5 w-5" aria-hidden="true" />}
            iconTone="bg-sky-500/10 text-sky-500"
            label="واحد‌های سازمانی فعال"
            value={fa(summary.activeUnits)}
            suffix="دپارتمان تخصصی"
            footer={
              <div className="flex items-center justify-between text-xs text-muted-foreground">
                <span>{fa(summary.units)} واحد در ساختار سازمانی</span>
                <Link
                  href="/home/hr/organization"
                  className="font-medium text-sky-500 transition hover:underline"
                >
                  مشاهده چارت ←
                </Link>
              </div>
            }
          />
          <KpiCard
            icon={<FileWarning className="h-5 w-5" aria-hidden="true" />}
            iconTone="bg-destructive/10 text-destructive"
            label="نیازمند بررسی و تأیید مدارک"
            value={fa(summary.missingAccounts + summary.withoutAssignment)}
            valueTone="text-destructive"
            suffix="پرونده استخدامی"
            footer={
              <div className="flex items-center justify-between text-xs">
                <span className="text-muted-foreground">فاقد حساب یا انتساب سازمانی</span>
                <span className="font-medium text-destructive">بررسی سریع</span>
              </div>
            }
          />
        </div>
      )}

      {/* Filter bar + active-filter chips */}
      <div className="mb-5 rounded-2xl border border-border bg-card p-4">
        <div className="grid grid-cols-1 gap-3 md:grid-cols-12">
          <div className="relative md:col-span-4">
            <Search
              aria-hidden="true"
              className="pointer-events-none absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
            />
            <input
              id="hr-employee-search"
              name="search"
              type="search"
              placeholder="جستجو بر اساس نام یا کد پرسنلی…"
              value={searchInput}
              onChange={(event) => setSearchInput(event.target.value)}
              className="h-10 w-full rounded-xl border border-input bg-surface ps-10 pe-3 text-sm text-foreground transition placeholder:text-muted-foreground focus:border-primary focus:outline-none focus:ring-2 focus:ring-ring/30"
            />
          </div>
          <div className="md:col-span-2">
          <Select
            id="hr-employee-unit-filter"
            name="unitFilter"
            value={query.filters.organizationUnitId}
            options={unitFilterOptions}
            aria-label="واحد سازمانی" className="h-10 rounded-xl text-sm"
            onChange={(event) => {
              const unitId = event.target.value;
              // The unit cascade may keep `positionId` (same object values after
              // the rebuild) or drop it; it always rebuilds `filters` and resets
              // the page to 1, so compare against CURRENT query: arm only when an
              // effect input actually moves (no-op selects must not strand the
              // spinner).
              const current = query.filters;
              const keepPosition =
                current.positionId.length === 0 ||
                positions.some(
                  (position) =>
                    position.id === current.positionId &&
                    (unitId.length === 0 || position.organizationUnitId === unitId),
                );
              const nextPosition = keepPosition ? current.positionId : '';
              const willChange =
                current.organizationUnitId !== unitId ||
                current.positionId !== nextPosition ||
                query.page !== 1;
              if (willChange) {
                setLoading(true);
                setError(null);
                setStatus(null);
              }
              // A position from the previously selected unit is not a legal filter for
              // this one, so it is dropped together with the unit that owned it.
              setQuery((prev) => {
                const keepPrev =
                  prev.filters.positionId.length === 0 ||
                  positions.some(
                    (position) =>
                      position.id === prev.filters.positionId &&
                      (unitId.length === 0 || position.organizationUnitId === unitId),
                  );
                return {
                  ...prev,
                  filters: {
                    ...prev.filters,
                    organizationUnitId: unitId,
                    positionId: keepPrev ? prev.filters.positionId : '',
                  },
                  page: 1,
                };
              });
            }}
          />
          </div>
          <div className="md:col-span-2">
          <Select
            id="hr-employee-position-filter"
            name="positionFilter"
            value={query.filters.positionId}
            options={positionFilterOptions}
            aria-label="سمت و رده شغلی" className="h-10 rounded-xl text-sm"
            onChange={(event) => applyFilter('positionId', event.target.value)}
          />
          </div>
          <div className="md:col-span-2">
          <Select
            id="hr-employee-status-filter"
            name="statusFilter"
            value={query.filters.status}
            options={statusOptions}
            aria-label="وضعیت شغلی" className="h-10 rounded-xl text-sm"
            onChange={(event) => applyFilter('status', event.target.value as Filters['status'])}
          />
          </div>
          <div className="md:col-span-2">
          <Select
            id="hr-employee-account-filter"
            name="accountFilter"
            value={query.filters.linked}
            options={accountOptions}
            aria-label="حساب کاربری سامانه" className="h-10 rounded-xl text-sm"
            onChange={(event) => applyFilter('linked', event.target.value as LinkedFilter)}
          />
          </div>
        </div>
        {activeChips.length > 0 && (
          <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-border/60 pt-3">
            <span className="text-xs text-muted-foreground">فیلتر‌های اعمال‌شده:</span>
            {activeChips.map((chip) => (
              <span
                key={chip.key}
                className="inline-flex items-center gap-1.5 rounded-full border border-border bg-secondary/60 px-3 py-1 text-xs text-foreground"
              >
                {chip.label}
                <button
                  type="button"
                  aria-label={`حذف فیلتر ${chip.label}`}
                  onClick={() => {
                    if (chip.key === 'search') setSearchInput('');
                    applyFilter(chip.key, '' as never);
                  }}
                  className="text-muted-foreground transition hover:text-foreground"
                >
                  <X className="h-3 w-3" aria-hidden="true" />
                </button>
              </span>
            ))}
            <button
              type="button"
              data-testid="hr-employee-clear-filters"
              onClick={clearFilters}
              className="text-xs font-medium text-primary transition hover:underline"
            >
              پاک‌سازی تمام فیلتر‌ها
            </button>
          </div>
        )}
      </div>

      {/* The register table */}
      {error ? (
        <CoreError message={error} onRetry={reload} />
      ) : isLoading ? (
        <CoreLoading lines={6} />
      ) : items.length === 0 ? (
        <CoreEmpty
          message={
            hasFilters
              ? 'هیچ کار‌مندی با این فیلتر‌ها یافت نشد.'
              : 'هنوز پرونده پرسنلی ثبت نشده است.'
          }
        />
      ) : (
        <div className="overflow-hidden rounded-2xl border border-border bg-card">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[62rem] text-right" data-testid="hr-employee-table">
              <thead className="border-b border-border bg-muted/40 text-xs text-muted-foreground">
                <tr>
                  <th className="w-10 px-4 py-3">
                    <input
                      type="checkbox"
                      aria-label="انتخاب همهٔ ردیف‌های این صفحه"
                      checked={allSelected}
                      onChange={toggleAll}
                      className="h-4 w-4 accent-[var(--primary)]"
                    />
                  </th>
                  <th className="px-3 py-3 font-semibold">اطلاعات کارمند</th>
                  {isVisible('code') && <th className="px-3 py-3 font-semibold">کد پرسنلی</th>}
                  {isVisible('unit') && <th className="px-3 py-3 font-semibold">واحد سازمانی</th>}
                  {isVisible('position') && <th className="px-3 py-3 font-semibold">سمت سازمانی</th>}
                  {isVisible('status') && <th className="px-3 py-3 font-semibold">وضعیت شغلی</th>}
                  {isVisible('startDate') && <th className="px-3 py-3 font-semibold">تاریخ استخدام</th>}
                  {isVisible('account') && <th className="px-3 py-3 font-semibold">حساب کاربری سامانه</th>}
                  <th className="px-4 py-3 text-left font-semibold">عملیات</th>
                </tr>
              </thead>
              <tbody>
                {items.map((employee) => {
                  const assignment = employee.currentAssignment;
                  const name = hrDisplayName(employee.identity, employee.employeeCode);
                  const rowSelected = selected.has(employee.id);
                  return (
                    <tr
                      key={employee.id}
                      data-selected={rowSelected}
                      className="group border-b border-border/50 transition-colors last:border-0 hover:bg-secondary/40 data-[selected=true]:bg-primary/5"
                    >
                      <td className="px-4 py-3.5 align-middle">
                        <input
                          type="checkbox"
                          aria-label={`انتخاب ${name}`}
                          checked={rowSelected}
                          onChange={() => toggleRow(employee.id)}
                          className="h-4 w-4 accent-[var(--primary)]"
                        />
                      </td>
                      <td className="px-3 py-3.5 align-middle">
                        <div className="flex items-center gap-3">
                          <Avatar employee={employee} />
                          <div className="flex min-w-0 flex-col">
                            <Link
                              href={`/home/hr/employees/${employee.id}`}
                              className="block truncate text-sm font-semibold text-foreground transition-colors group-hover:text-primary"
                              data-testid={`hr-employee-link-${employee.employeeCode}`}
                            >
                              {name}
                            </Link>
                            <span className="block truncate text-xs text-muted-foreground">
                              {employee.identity?.jobTitle ??
                                employee.identity?.department ??
                                employee.employeeCode}
                            </span>
                          </div>
                        </div>
                      </td>
                      {isVisible('code') && (
                        <td className="px-3 py-3.5 align-middle font-mono text-sm text-muted-foreground" dir="ltr">
                          {employee.employeeCode}
                        </td>
                      )}
                      {isVisible('unit') && (
                        <td className="px-3 py-3.5 align-middle text-sm">
                          {assignment?.organizationUnit?.name ?? '—'}
                        </td>
                      )}
                      {isVisible('position') && (
                        <td className="px-3 py-3.5 align-middle">
                          {assignment?.position?.title ? (
                            <span className="inline-flex items-center rounded bg-muted px-2 py-0.5 text-xs font-medium">
                              {assignment.position.title}
                            </span>
                          ) : (
                            '—'
                          )}
                        </td>
                      )}
                      {isVisible('status') && (
                        <td className="px-3 py-3.5 align-middle">
                          <StatusPill status={employee.status} />
                        </td>
                      )}
                      {isVisible('startDate') && (
                        <td className="px-3 py-3.5 align-middle text-sm tabular-nums text-muted-foreground">
                          {assignment ? hrDateLabel(assignment.startDate) : '—'}
                        </td>
                      )}
                      {isVisible('account') && (
                        <td className="px-3 py-3.5 align-middle">
                          <AccountCell employee={employee} />
                        </td>
                      )}
                      <td className="px-4 py-3.5 align-middle">
                        <div className="flex items-center justify-end gap-1">
                          <Link
                            href={`/home/hr/employees/${employee.id}`}
                            aria-label={`مشاهده پرونده ${name}`}
                            title="مشاهده پرونده کامل"
                            className="grid h-8 w-8 place-items-center rounded-lg text-muted-foreground transition hover:bg-secondary hover:text-foreground"
                          >
                            <Eye className="h-4 w-4" aria-hidden="true" />
                          </Link>
                          <Link
                            href={`/home/hr/employees/${employee.id}`}
                            aria-label={`ویرایش پرونده ${name}`}
                            title="ویرایش اطلاعات"
                            className="grid h-8 w-8 place-items-center rounded-lg text-muted-foreground transition hover:bg-secondary hover:text-foreground"
                          >
                            <Pencil className="h-4 w-4" aria-hidden="true" />
                          </Link>
                          <Link
                            href={`/home/hr/employees/${employee.id}`}
                            aria-label={employee.userId ? `سطح دسترسی ${name}` : `اتصال حساب ${name}`}
                            title={employee.userId ? 'تنظیم سطح دسترسی' : 'ساخت و اتصال حساب کاربری'}
                            className={`grid h-8 w-8 place-items-center rounded-lg transition ${
                              employee.userId
                                ? 'text-muted-foreground hover:bg-secondary hover:text-foreground'
                                : 'text-primary hover:bg-primary/10'
                            }`}
                          >
                            {employee.userId ? (
                              <Lock className="h-4 w-4" aria-hidden="true" />
                            ) : (
                              <UserPlus className="h-4 w-4" aria-hidden="true" />
                            )}
                          </Link>
                          <span
                            aria-hidden="true"
                            title="عملیات بیشتر"
                            className="grid h-8 w-8 place-items-center rounded-lg text-muted-foreground/50"
                          >
                            <MoreHorizontal className="h-4 w-4" />
                          </span>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Footer: «نمایش X تا Y» + row-count picker + page pills */}
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border px-4 py-3">
            <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
              <span data-testid="hr-employee-total">
                نمایش {fa(firstRow)} تا {fa(lastRow)} از مجموع {fa(total)} پرونده
              </span>
              <label className="flex items-center gap-1.5">
                تعداد سطر:
                <select
                  aria-label="تعداد سطر"
                  value={query.pageSize}
                  onChange={(event) => {
                    const size = Number(event.target.value);
                    if (size !== query.pageSize || query.page !== 1) {
                      setLoading(true);
                      setError(null);
                      setStatus(null);
                    }
                    setQuery((prev) => ({ ...prev, pageSize: size, page: 1 }));
                  }}
                  className="rounded-lg border border-border bg-surface px-2 py-1 text-xs text-foreground"
                >
                  {PAGE_SIZE_OPTIONS.map((size) => (
                    <option key={size} value={size}>
                      {fa(size)}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            {/* Page pills + prev/next render only when a second page exists. */}
            {pageCount > 1 && (
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                data-testid="hr-employee-prev"
                disabled={query.page <= 1 || isLoading}
                onClick={() => {
                  // Always moves `page` down (the button is disabled at page 1),
                  // so the effect refires — arm in the same commit.
                  setLoading(true);
                  setError(null);
                  setStatus(null);
                  setQuery((prev) => ({ ...prev, page: Math.max(1, prev.page - 1) }));
                }}
                className="flex items-center gap-1 rounded-lg border border-border px-3 py-1.5 text-xs text-muted-foreground transition hover:bg-secondary hover:text-foreground disabled:opacity-40"
              >
                <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
                صفحه قبلی
              </button>
              {pagePills.map((p, i) =>
                p === 'gap' ? (
                  <span key={`gap-${i}`} className="px-1 text-xs text-muted-foreground">…</span>
                ) : (
                  <button
                    key={p}
                    type="button"
                    aria-current={p === query.page ? 'page' : undefined}
                    onClick={() => {
                      if (p !== query.page) {
                        setLoading(true);
                        setError(null);
                        setStatus(null);
                        setQuery((prev) => ({ ...prev, page: p }));
                      }
                    }}
                    className={`h-8 min-w-8 rounded-lg px-2 text-xs font-medium tabular-nums transition ${
                      p === query.page
                        ? 'bg-primary text-primary-foreground'
                        : 'border border-border text-muted-foreground hover:bg-secondary hover:text-foreground'
                    }`}
                  >
                    {fa(p)}
                  </button>
                ),
              )}
              <button
                type="button"
                data-testid="hr-employee-next"
                disabled={query.page >= pageCount || isLoading}
                onClick={() => {
                  // Same: always moves `page` up, so the effect refires.
                  setLoading(true);
                  setError(null);
                  setStatus(null);
                  setQuery((prev) => ({ ...prev, page: prev.page + 1 }));
                }}
                className="flex items-center gap-1 rounded-lg border border-border px-3 py-1.5 text-xs text-muted-foreground transition hover:bg-secondary hover:text-foreground disabled:opacity-40"
              >
                صفحه بعدی
                <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
            )}
          </div>
        </div>
      )}

      {isImportOpen && (
        <BulkImportDialog
          isSaving={isSaving}
          onClose={() => setImportOpen(false)}
          onImport={handleImport}
        />
      )}
    </div>
  );
}
