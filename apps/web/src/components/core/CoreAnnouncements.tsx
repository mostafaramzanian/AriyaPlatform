'use client';

import * as React from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Archive, BarChart3, CheckCircle2, Clock, Megaphone, Search } from 'lucide-react';
import { useAuth } from '@/components/providers/AuthProvider';
import { CoreApiError } from '@/lib/core-http';
import {
  listAnnouncements,
  createAnnouncement,
  editAnnouncement,
  transitionAnnouncement,
  markAnnouncementRead,
  uploadAnnouncementAttachment,
  removeAnnouncementAttachment,
  getAnnouncementAttachmentUrl,
  fetchReadReport,
  type Announcement,
  type AnnouncementPage,
  type AnnouncementAttachment,
  type AudienceMode,
  type ReadReport,
} from '@/lib/announcements-api';
import { fetchDirectory, type DirectoryMember } from '@/lib/directory-api';
import { formatNotificationTime } from '@/lib/notifications-api';
import { toPersianDigits } from '@/lib/calendar-api';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { useCorePermissions } from './useCorePermissions';
import { CoreLoading } from './CoreStates';
import { useRealtimeVersion } from '@/components/providers/RealtimeProvider';
import { cn } from '@/lib/utils';
import type { CoreWidgetContext } from './CoreDashboardWidgets';

const STATUS_LABELS = { DRAFT: 'پیش‌نویس', PUBLISHED: 'منتشر‌شده', ARCHIVED: 'بایگانی‌شده' };

function SearchIcon() {
  return (
    <Search
      className="pointer-events-none absolute start-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground"
      aria-hidden="true"
    />
  );
}

/**
 * The read-rate bar from the management reference: `fetchReadReport` answers
 * `read`/`total` for a PUBLISHED announcement — the same aggregate the
 * «گزارش مطالعه» toggle drills into. Renders nothing while unmeasured, and a
 * plain "—" when the audience is unresolvable (GROUPS, still fail-closed).
 */
function ReadRateBar({ id }: { id: string }) {
  const [report, setReport] = React.useState<{ read: number; total: number } | null>(null);
  React.useEffect(() => {
    let active = true;
    fetchReadReport(id, 1, 'all')
      .then((r) => {
        if (active && r.resolvable) setReport({ read: r.read, total: r.total });
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [id]);
  if (!report) return null;
  const pct = report.total > 0 ? Math.round((report.read / report.total) * 100) : 0;
  return (
    <div dir="ltr" className="space-y-1.5">
      <div className="flex items-center justify-between text-xs" dir="rtl">
        <span className="font-medium text-muted-foreground">نرخ مطالعه و تأیید:</span>
        <span className="font-bold text-emerald-500">
          {toPersianDigits(pct)}٪ ({toPersianDigits(report.read)} / {toPersianDigits(report.total)})
        </span>
      </div>
      <div className="h-2 w-full overflow-hidden rounded-full bg-muted">
        <div
          className="h-full rounded-full bg-gradient-to-r from-emerald-400 to-primary transition-all"
          style={{ width: `${pct}%` }}
        />
      </div>
    </div>
  );
}
const AUDIENCE_LABELS = { ALL: 'کل سازمان', USERS: 'افراد مشخص', GROUPS: 'گروه‌های سازمانی' };

function PaperclipIcon() {
  return (
    <svg
      className="me-1 inline h-3.5 w-3.5"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      aria-hidden="true"
    >
      <path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48" />
    </svg>
  );
}

function failureMessage(error: unknown) {
  if (error instanceof CoreApiError) {
    if (error.status === 403) return 'به این بخش دسترسی ندارید یا عضویت سازمانی شما معتبر نیست.';
    if (error.status === 404 || error.status === 405 || error.status === 503)
      return 'منبع اطلاعیه‌ها در دسترس نیست.';
  }
  return 'دریافت یا ذخیره اطلاعیه‌ها با خطا روبه‌رو شد؛ دوباره تلاش کنید.';
}

/** Icon-chip tones cycle per row, like the reference's announcement micro-cards. */
const MICRO_TONES = [
  'bg-primary/15 text-primary border-primary/25',
  'bg-sky-500/15 text-sky-600 dark:text-sky-400 border-sky-500/25',
  'bg-amber-500/15 text-amber-600 dark:text-amber-400 border-amber-500/25',
  'bg-cyan-500/15 text-cyan-600 dark:text-cyan-400 border-cyan-500/25',
] as const;

/**
 * One announcement as a Stitch micro-card: tinted icon chip, title, a REAL badge
 * («جدید» only while `readAt` is null; otherwise the audience scope), a two-line
 * body clamp, publisher + relative time, attachments, and the existing
 * mark-as-read action. Same data contract as the dense management rows — only
 * the presentation follows the reference.
 */
function AnnouncementMicroCard({
  item,
  index,
  busy,
  onMarkRead,
  onAttachmentError,
}: {
  item: Announcement;
  index: number;
  busy: boolean;
  onMarkRead: () => void;
  onAttachmentError: () => void;
}) {
  const unread = item.readAt == null;
  return (
    <li
      className="group relative min-w-0 overflow-hidden rounded-xl border border-border bg-muted/20 transition-all hover:border-primary/40 hover:bg-muted/30"
      data-testid="announcement-micro-card"
    >
      {/* Accent stripe — Stitch card anatomy. */}
      <span
        aria-hidden="true"
        className={cn(
          'absolute inset-x-0 top-0 h-0.5 bg-gradient-to-l',
          unread ? 'from-emerald-500 via-primary to-blue-500' : 'from-border via-muted to-border'
        )}
      />
      <div className="p-3.5">
        {/* Badge row — «جدید»/audience from the REAL contract, icon chip tinted. */}
        <div className="flex items-start justify-between gap-2">
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            {unread && (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-0.5 text-[11px] font-bold text-emerald-600 dark:text-emerald-400">
                <span
                  className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-500"
                  aria-hidden="true"
                />
                جدید
              </span>
            )}
            <span className="inline-flex items-center rounded-md border border-primary/25 bg-primary/10 px-2 py-0.5 text-[11px] font-semibold text-primary">
              {item.audienceMode === 'USERS' ? 'اختصاصی' : 'سازمانی'}
            </span>
          </div>
          <span
            className={`grid h-7 w-7 shrink-0 place-items-center rounded-lg border ${MICRO_TONES[index % MICRO_TONES.length]}`}
          >
            <Megaphone className="h-3.5 w-3.5" aria-hidden="true" />
          </span>
        </div>

        {/* Title + excerpt */}
        <h4 className="mt-2 line-clamp-1 break-words text-sm font-bold text-foreground transition-colors group-hover:text-primary [overflow-wrap:anywhere]">
          {item.title}
        </h4>
        <p className="mt-1.5 line-clamp-2 break-words text-xs leading-6 text-muted-foreground [overflow-wrap:anywhere]">
          {item.body}
        </p>

        {/* Metadata bar — sender, publish date, audience: all REAL fields. */}
        <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
          <span className="inline-flex items-center gap-1.5">{item.publisherName ?? 'سازمان'}</span>
          {item.publishedAt && (
            <span className="inline-flex items-center gap-1.5">
              •&nbsp;{formatNotificationTime(item.publishedAt)}
            </span>
          )}
        </div>

        {(item.attachments?.length ?? 0) > 0 && (
          <ul className="mt-2 space-y-1" aria-label="پیوست‌ها">
            {item.attachments!.map((att) => (
              <li key={att.id}>
                <button
                  type="button"
                  className="text-xs font-medium text-primary hover:underline"
                  onClick={() =>
                    void getAnnouncementAttachmentUrl(att.id)
                      .then((url) => window.open(url, '_blank', 'noopener'))
                      .catch(onAttachmentError)
                  }
                >
                  <PaperclipIcon />
                  {att.fileName}
                </button>
              </li>
            ))}
          </ul>
        )}

        {/* Footer actions — same real contract as before. */}
        <div className="mt-3 flex items-center justify-between gap-2 border-t border-border/60 pt-2.5">
          <Link
            href="/home/announcements"
            className="text-xs font-medium text-primary hover:underline"
          >
            مشاهده کامل
          </Link>
          {unread && (
            <button
              type="button"
              disabled={busy}
              onClick={onMarkRead}
              className="text-xs font-medium text-muted-foreground transition hover:text-primary disabled:opacity-50"
            >
              علامت‌گذاری خوانده‌شده
            </button>
          )}
        </div>
        {(item.startsAt || item.endsAt) && (
          <p className="mt-1.5 text-[11px] text-muted-foreground">
            بازه نمایش: {item.startsAt ? formatNotificationTime(item.startsAt) : 'از زمان انتشار'} —{' '}
            {item.endsAt ? formatNotificationTime(item.endsAt) : 'بدون پایان'}
          </p>
        )}
      </div>
    </li>
  );
}

/**
 * The dashboard announcements surface WITHOUT a card of its own — it renders as a
 * tab inside `CommunicationsCenterWidget` (`CoreCommunicationsCenter.tsx`). Same
 * source, same permission-gated management link as the retired standalone card.
 *
 * IT NO LONGER REPORTS AN UNREAD COUNT (Phase 7.23 / D-722-2, Phase 7.24). What it used to
 * report was the unread number among the ten rows it happened to have loaded, and that is not
 * a count: it reads zero as soon as the unread ones fall off page one. The chip that consumed
 * it now reads the caller-scoped aggregate `GET /announcements/unread-count` for itself, so
 * this surface is left with one job and no second definition of "unread". The READING model is
 * unchanged — `readAt` still drives the per-row badge — only the aggregate moved server-side.
 */
export function AnnouncementsBody({ context }: { context: CoreWidgetContext }) {
  return (
    <>
      {context.enforcePermissions && context.rbac.permissions.includes('announcements.manage') && (
        <Link
          href="/home/announcements"
          className="mb-4 inline-block text-sm font-medium text-primary hover:underline"
        >
          مدیریت اطلاعیه‌ها
        </Link>
      )}
      <AnnouncementList management={false} />
    </>
  );
}

/** Permission-aware destination: managers get the management workspace; employees get their feed. */
export function AnnouncementsView() {
  const { isAuthenticated } = useAuth();
  const permissions = useCorePermissions(isAuthenticated);
  if (permissions.isLoading) return <CoreLoading label="در حال بررسی دسترسی‌ها..." />;
  if (permissions.error)
    return (
      <p role="alert" className="text-destructive">
        بررسی دسترسی ناموفق بود؛ صفحه را دوباره بار‌گذاری کنید.
      </p>
    );
  if (permissions.permissions.includes('announcements.manage'))
    return <AnnouncementManagementView />;
  return (
    <section className="core-card space-y-5 p-core-card" aria-label="اطلاعیه‌های سازمان">
      <div>
        <h2 className="text-xl font-bold">اطلاعیه‌های سازمان</h2>
        <p className="mt-2 text-sm text-muted-foreground">
          اطلاعیه‌های منتشر‌شده برای شما در اینجا نمایش داده می‌شود.
        </p>
      </div>
      <AnnouncementList management={false} />
    </section>
  );
}

export function AnnouncementManagementView() {
  const { isAuthenticated } = useAuth();
  const permissions = useCorePermissions(isAuthenticated);
  if (permissions.isLoading) return <CoreLoading label="در حال بررسی دسترسی‌ها..." />;
  if (permissions.error)
    return (
      <p role="alert" className="text-destructive">
        بررسی دسترسی ناموفق بود؛ صفحه را دوباره بار‌گذاری کنید.
      </p>
    );
  if (!permissions.permissions.includes('announcements.manage'))
    return <p role="alert">مجوز مدیریت اطلاعیه‌ها را ندارید.</p>;
  return (
    <div className="space-y-4">
      {/* Banner — Stitch management hero: gradient card, title, metric tiles.
          Only REAL figures render: کل اطلاعیه‌ها is fed by the list's server
          total once the first page answers (no fabricated count). */}
      <section
        className="relative overflow-hidden rounded-2xl border border-border bg-gradient-to-l from-card via-muted/40 to-card p-6"
        data-testid="announcements-mgmt-banner"
      >
        <div
          aria-hidden="true"
          className="absolute -top-16 -left-16 h-56 w-56 rounded-full bg-primary/10 blur-3xl"
        />
        <div className="relative flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-2">
            <h2 className="text-2xl font-black tracking-tight text-foreground">
              مدیریت و پایش اطلاعیه‌های سازمانی
            </h2>
            <p className="max-w-2xl text-xs leading-6 text-muted-foreground sm:text-sm">
              اطلاعیه‌ها پس از تأیید نهایی برای مخاطبان هدف منتشر می‌شوند. وضعیت دریافت و بازخورد
              کارکنان در هر اطلاعیه به‌صورت برخط تحلیل می‌شود.
            </p>
          </div>
        </div>
      </section>
      <AnnouncementList management />
    </div>
  );
}

interface ManagementFilters {
  status?: 'DRAFT' | 'PUBLISHED' | 'ARCHIVED';
  audienceMode?: AudienceMode;
  q?: string;
  sort?: 'newest' | 'oldest';
}

const STATUS_TABS: Array<{ id?: 'DRAFT' | 'PUBLISHED' | 'ARCHIVED'; label: string }> = [
  { id: undefined, label: 'همه اطلاعیه‌ها' },
  { id: 'PUBLISHED', label: 'منتشر شده' },
  { id: 'DRAFT', label: 'پیش‌نویس‌ها' },
  { id: 'ARCHIVED', label: 'بایگانی شده' },
];

function AnnouncementList({ management }: { management: boolean }) {
  const router = useRouter();
  const [page, setPage] = React.useState(1);
  const [revision, setRevision] = React.useState(0);
  const [editing, setEditing] = React.useState<Announcement | null | undefined>(undefined);
  const [filters, setFilters] = React.useState<ManagementFilters>({});
  const refresh = () => setRevision((value) => value + 1);
  const applyFilters = (next: ManagementFilters) => {
    setFilters(next);
    setPage(1);
  };
  return (
    <div className="space-y-4">
      {management && editing !== undefined && (
        <AnnouncementEditor
          key={editing?.id ?? 'new'}
          item={editing}
          onCancel={() => setEditing(undefined)}
          onSaved={() => {
            setEditing(undefined);
            refresh();
          }}
        />
      )}
      <AnnouncementPageContent
        key={`${page}:${revision}`}
        management={management}
        page={page}
        filters={filters}
        onFiltersChange={applyFilters}
        onPage={setPage}
        onEdit={setEditing}
        onCreate={management ? () => router.push('/home/announcements/new') : undefined}
        onRefresh={refresh}
      />
    </div>
  );
}

function AnnouncementPageContent({
  management,
  page,
  filters,
  onFiltersChange,
  onPage,
  onEdit,
  onCreate,
  onRefresh,
}: {
  management: boolean;
  page: number;
  filters: ManagementFilters;
  onFiltersChange: (f: ManagementFilters) => void;
  onPage: (page: number) => void;
  onEdit: (item: Announcement) => void;
  onCreate?: () => void;
  onRefresh: () => void;
}) {
  const [data, setData] = React.useState<AnnouncementPage | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [qInput, setQInput] = React.useState(filters.q ?? '');
  // An `announcement.published` frame re-arms this read through the version dep.
  const realtimeVersion = useRealtimeVersion('announcements');
  React.useEffect(() => {
    let active = true;
    (management ? listAnnouncements(page, true, filters) : listAnnouncements(page, false))
      .then((result) => {
        if (active) setData(result);
      })
      .catch((failure: unknown) => {
        if (active) setError(failureMessage(failure));
      });
    return () => {
      active = false;
    };
  }, [page, management, realtimeVersion, filters]);

  // Debounce the search field into a server filter — one read per pause, not per key.
  React.useEffect(() => {
    const handle = setTimeout(() => {
      if ((qInput.trim() || undefined) !== filters.q)
        onFiltersChange({ ...filters, q: qInput.trim() || undefined });
    }, 400);
    return () => clearTimeout(handle);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [qInput]);

  async function transition(item: Announcement, status: 'PUBLISHED' | 'ARCHIVED') {
    setBusy(true);
    setError(null);
    try {
      await transitionAnnouncement(item.id, status, item.version);
      onRefresh();
    } catch (failure) {
      setError(
        failure instanceof CoreApiError && failure.status === 409
          ? 'اطلاعیه تغییر کرده است؛ بهروز‌رسانی کنید.'
          : failureMessage(failure)
      );
    } finally {
      setBusy(false);
    }
  }

  if (error && !data)
    return (
      <div role="alert" className="space-y-3 rounded-xl border border-destructive/30 p-4">
        <p className="text-sm text-destructive">{error}</p>
        <Button
          className="border border-border bg-background text-foreground hover:bg-muted"
          onClick={onRefresh}
        >
          تلاش مجدد
        </Button>
      </div>
    );
  if (!data) return <CoreLoading label="در حال دریافت اطلاعیه‌ها..." />;
  const counts = data.statusCounts;
  const registerTotal = counts ? counts.DRAFT + counts.PUBLISHED + counts.ARCHIVED : data.total;
  return (
    <div className="space-y-4" aria-busy={busy}>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {management && counts && (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4" data-testid="announcements-metrics">
          {[
            {
              label: 'کل اطلاعیه‌ها',
              value: registerTotal,
              unit: 'مورد',
              icon: Megaphone,
              tone: 'text-primary bg-primary/10 border-primary/25',
            },
            {
              label: 'منتشر شده و فعال',
              value: counts.PUBLISHED,
              unit: 'اطلاعیه',
              icon: CheckCircle2,
              tone: 'text-emerald-500 bg-emerald-500/10 border-emerald-500/25',
            },
            {
              label: 'پیش‌نویس / در انتظار',
              value: counts.DRAFT,
              unit: 'مورد',
              icon: Clock,
              tone: 'text-amber-500 bg-amber-500/10 border-amber-500/25',
            },
            {
              label: 'بایگانی شده',
              value: counts.ARCHIVED,
              unit: 'بایگانی',
              icon: Archive,
              tone: 'text-muted-foreground bg-muted/40 border-border',
            },
          ].map((tile) => {
            const TileIcon = tile.icon;
            return (
              <div key={tile.label} className="rounded-xl border border-border bg-muted/20 p-4">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-xs font-medium text-muted-foreground">{tile.label}</p>
                  <span
                    className={cn(
                      'grid h-8 w-8 shrink-0 place-items-center rounded-lg border',
                      tile.tone
                    )}
                  >
                    <TileIcon className="h-4 w-4" aria-hidden="true" />
                  </span>
                </div>
                <p className="mt-2 text-xl font-bold text-foreground">
                  {toPersianDigits(tile.value)}{' '}
                  <span className="text-xs font-normal text-muted-foreground">{tile.unit}</span>
                </p>
              </div>
            );
          })}
        </div>
      )}
      {management && (
        <div
          className="flex flex-col gap-3 rounded-xl border border-border bg-muted/20 p-3.5 md:flex-row md:items-center md:justify-between"
          data-testid="announcements-toolbar"
        >
          {/* Status tabs — every filter is a server read, so the tab total and
            the page it paints can never disagree. */}
          <div className="flex items-center gap-1.5 overflow-x-auto">
            {STATUS_TABS.map((t) => {
              const count = t.id === undefined ? registerTotal : (counts?.[t.id] ?? 0);
              const active = filters.status === t.id;
              return (
                <button
                  key={t.label}
                  type="button"
                  aria-pressed={active}
                  onClick={() => onFiltersChange({ ...filters, status: t.id })}
                  className={cn(
                    'whitespace-nowrap rounded-xl px-3.5 py-2 text-xs font-medium transition-all',
                    active
                      ? 'bg-primary text-primary-foreground shadow-sm'
                      : 'border border-border bg-muted/40 text-muted-foreground hover:bg-muted hover:text-foreground'
                  )}
                >
                  {t.label} ({toPersianDigits(count)})
                </button>
              );
            })}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="دامنه مخاطب"
              value={filters.audienceMode ?? ''}
              onChange={(e) =>
                onFiltersChange({
                  ...filters,
                  audienceMode: (e.target.value || undefined) as AudienceMode | undefined,
                })
              }
              className="rounded-lg border border-border bg-background px-2.5 py-2 text-xs text-foreground"
            >
              <option value="">همه دامنه‌ها</option>
              <option value="ALL">دامنه انتشار: عمومی</option>
              <option value="USERS">مخاطبان مشخص</option>
              <option value="GROUPS">گروه سازمانی</option>
            </select>
            <select
              aria-label="مرتب‌سازی"
              value={filters.sort ?? 'newest'}
              onChange={(e) =>
                onFiltersChange({ ...filters, sort: e.target.value as 'newest' | 'oldest' })
              }
              className="rounded-lg border border-border bg-background px-2.5 py-2 text-xs text-foreground"
            >
              <option value="newest">مرتب‌سازی: جدیدترین انتشار</option>
              <option value="oldest">مرتب‌سازی: قدیمی‌ترین</option>
            </select>
            <div className="relative">
              <SearchIcon />
              <Input
                type="search"
                value={qInput}
                onChange={(e) => setQInput(e.target.value)}
                placeholder="جستجو در عنوان یا متن..."
                className="w-52 pe-8 ps-3 py-2 text-xs"
                aria-label="جستجو در اطلاعیه‌ها"
              />
            </div>
            {onCreate && (
              <Button type="button" className="gap-1.5 text-xs" onClick={onCreate}>
                + ایجاد اطلاعیه جدید
              </Button>
            )}
          </div>
        </div>
      )}
      <p className="text-xs text-muted-foreground">
        {toPersianDigits(data.total)} اطلاعیه {management ? 'در سازمان' : 'فعال'}
      </p>
      {data.items.length === 0 ? (
        <p className="rounded-xl border border-dashed border-border p-6 text-sm text-muted-foreground">
          {management
            ? 'هنوز اطلاعیه‌ای ثبت نشده است.'
            : 'اطلاعیه فعالی برای سازمان شما وجود ندارد.'}
        </p>
      ) : (
        <ul className="space-y-3">
          {data.items.map((item, index) =>
            management ? (
              <li
                key={item.id}
                className="relative min-w-0 overflow-hidden rounded-2xl border border-border bg-muted/20 transition-all hover:border-primary/40"
              >
                {/* Accent stripe — Stitch management card. */}
                <span
                  aria-hidden="true"
                  className={cn(
                    'absolute inset-x-0 top-0 h-1 bg-gradient-to-l',
                    item.status === 'PUBLISHED'
                      ? 'from-emerald-500 via-primary to-blue-500'
                      : item.status === 'DRAFT'
                        ? 'from-amber-500/70 via-border to-border'
                        : 'from-muted via-border to-border'
                  )}
                />
                <div className="flex flex-col gap-4 p-5 lg:flex-row lg:items-start lg:justify-between">
                  <div className="min-w-0 flex-1 space-y-2.5">
                    {/* Badge row — status, audience: all REAL fields. */}
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={cn(
                          'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-bold',
                          item.status === 'PUBLISHED'
                            ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
                            : item.status === 'DRAFT'
                              ? 'border-amber-500/30 bg-amber-500/10 text-amber-600 dark:text-amber-400'
                              : 'border-border bg-muted text-muted-foreground'
                        )}
                      >
                        {item.status === 'PUBLISHED' && (
                          <span
                            className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-500"
                            aria-hidden="true"
                          />
                        )}
                        {STATUS_LABELS[item.status]}
                      </span>
                      <span className="inline-flex items-center rounded-md border border-primary/25 bg-primary/10 px-2 py-0.5 text-[11px] font-semibold text-primary">
                        مخاطب: {AUDIENCE_LABELS[item.audienceMode ?? 'ALL']}
                      </span>
                      <span className="rounded-md border border-border bg-muted/60 px-2 py-0.5 text-[11px] text-muted-foreground">
                        {item.id}
                      </span>
                    </div>
                    {/* Title & body */}
                    <h4 className="break-words text-base font-bold text-foreground [overflow-wrap:anywhere]">
                      {item.title}
                    </h4>
                    <p className="whitespace-pre-wrap break-words text-sm leading-7 text-foreground/80 [overflow-wrap:anywhere]">
                      {item.body}
                    </p>
                    {/* Metadata bar */}
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 pt-1 text-xs text-muted-foreground">
                      <span>
                        فرستنده:{' '}
                        <strong className="text-foreground/80">
                          {item.publisherName ?? 'منتشر نشده'}
                        </strong>
                      </span>
                      {item.publishedAt && (
                        <span>
                          تاریخ انتشار:{' '}
                          <span className="text-foreground/70">
                            {formatNotificationTime(item.publishedAt)}
                          </span>
                        </span>
                      )}
                      {(item.startsAt || item.endsAt) && (
                        <span>
                          بازه نمایش:{' '}
                          {item.startsAt ? formatNotificationTime(item.startsAt) : 'از زمان انتشار'}{' '}
                          — {item.endsAt ? formatNotificationTime(item.endsAt) : 'بدون پایان'}
                        </span>
                      )}
                    </div>
                    {(item.attachments?.length ?? 0) > 0 && (
                      <ul className="space-y-1 pt-1" aria-label="پیوست‌ها">
                        {item.attachments!.map((att) => (
                          <li key={att.id}>
                            <button
                              type="button"
                              className="text-sm font-medium text-primary hover:underline"
                              onClick={() =>
                                void getAnnouncementAttachmentUrl(att.id)
                                  .then((url) => window.open(url, '_blank', 'noopener'))
                                  .catch(() => setError('دریافت پیوست ناموفق بود.'))
                              }
                            >
                              <PaperclipIcon />
                              {att.fileName}
                            </button>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                  {/* Actions column — Stitch right block: compact buttons like the
              reference (small, icon-led), never the default large size. */}
                  {item.status !== 'ARCHIVED' && (
                    <div className="flex w-full shrink-0 flex-col gap-3 self-stretch rounded-xl border border-border bg-muted/30 p-3 lg:w-64">
                      {item.status === 'PUBLISHED' && <ReadRateBar id={item.id} />}
                      <div className="mt-auto flex flex-wrap items-center gap-1.5 border-t border-border/60 pt-2.5">
                        {item.status === 'DRAFT' && (
                          <>
                            <Button
                              disabled={busy}
                              onClick={() => {
                                if (window.confirm('این اطلاعیه برای اعضای سازمان منتشر شود؟'))
                                  void transition(item, 'PUBLISHED');
                              }}
                              className="h-8 flex-1 gap-1.5 rounded-lg px-3 text-xs font-semibold"
                            >
                              انتشار
                            </Button>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => onEdit(item)}
                              className="inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-lg border border-border bg-muted/40 px-2.5 text-[11px] font-medium text-muted-foreground transition hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50"
                            >
                              ویرایش
                            </button>
                          </>
                        )}
                        {item.status === 'PUBLISHED' && <ReadReportToggle id={item.id} />}
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => {
                            if (window.confirm('اطلاعیه بایگانی شود؟'))
                              void transition(item, 'ARCHIVED');
                          }}
                          className="inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-lg border border-border bg-muted/40 px-2.5 text-[11px] font-medium text-muted-foreground transition hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50"
                        >
                          بایگانی
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              </li>
            ) : (
              <AnnouncementMicroCard
                key={item.id}
                item={item}
                index={index}
                busy={busy}
                onMarkRead={() => {
                  setBusy(true);
                  markAnnouncementRead(item.id)
                    .then(onRefresh)
                    .catch(() => {})
                    .finally(() => setBusy(false));
                }}
                onAttachmentError={() => setError('دریافت پیوست ناموفق بود.')}
              />
            )
          )}
        </ul>
      )}
      <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
        <Button
          className="border border-border bg-background text-foreground hover:bg-muted"
          disabled={page <= 1 || busy}
          onClick={() => onPage(page - 1)}
        >
          قبلی
        </Button>
        <span>صفحه {toPersianDigits(page)}</span>
        <Button
          className="border border-border bg-background text-foreground hover:bg-muted"
          disabled={page * data.pageSize >= data.total || busy}
          onClick={() => onPage(page + 1)}
        >
          بعدی
        </Button>
      </div>
    </div>
  );
}

function AnnouncementEditor({
  item,
  onCancel,
  onSaved,
}: {
  item: Announcement | null;
  onCancel: () => void;
  onSaved: () => void;
}) {
  const [title, setTitle] = React.useState(item?.title ?? '');
  const [body, setBody] = React.useState(item?.body ?? '');
  const [startsAt, setStartsAt] = React.useState(item?.startsAt ? localTime(item.startsAt) : '');
  const [endsAt, setEndsAt] = React.useState(item?.endsAt ? localTime(item.endsAt) : '');
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [audienceMode, setAudienceMode] = React.useState<AudienceMode>(item?.audienceMode ?? 'ALL');
  const [recipients, setRecipients] = React.useState<DirectoryMember[]>([]);
  const invalidWindow = Boolean(startsAt && endsAt && endsAt <= startsAt);
  const needsRecipients = audienceMode === 'USERS' && recipients.length === 0;
  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!title.trim() || !body.trim() || invalidWindow || needsRecipients || busy) return;
    setBusy(true);
    setError(null);
    try {
      const input = {
        title: title.trim(),
        body: body.trim(),
        startsAt: startsAt ? new Date(startsAt).toISOString() : null,
        endsAt: endsAt ? new Date(endsAt).toISOString() : null,
        audienceMode,
        audienceUserIds: audienceMode === 'USERS' ? recipients.map((m) => m.id) : [],
      };
      if (item) await editAnnouncement(item.id, { ...input, version: item.version });
      else await createAnnouncement(input);
      onSaved();
    } catch (failure) {
      setError(
        failure instanceof CoreApiError && failure.status === 409
          ? 'نسخه اطلاعیه تغییر کرده است؛ فهرست را بهروز‌رسانی کنید.'
          : failureMessage(failure)
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <form
      onSubmit={submit}
      className="space-y-4 rounded-xl border border-primary/30 p-4"
      aria-label={item ? 'ویرایش پیش‌نویس اطلاعیه' : 'ثبت پیش‌نویس اطلاعیه'}
    >
      <label className="block space-y-2 text-sm">
        <span>عنوان اطلاعیه</span>
        <Input
          required
          maxLength={180}
          value={title}
          onChange={(event) => setTitle(event.target.value)}
        />
      </label>
      <label className="block space-y-2 text-sm">
        <span>متن اطلاعیه</span>
        <Textarea
          required
          maxLength={10000}
          rows={5}
          value={body}
          onChange={(event) => setBody(event.target.value)}
        />
      </label>
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="block space-y-2 text-sm">
          <span>شروع نمایش (اختیاری، زمان محلی)</span>
          <Input
            type="datetime-local"
            dir="ltr"
            value={startsAt}
            onChange={(event) => setStartsAt(event.target.value)}
          />
        </label>
        <label className="block space-y-2 text-sm">
          <span>پایان نمایش (اختیاری، زمان محلی)</span>
          <Input
            type="datetime-local"
            dir="ltr"
            value={endsAt}
            onChange={(event) => setEndsAt(event.target.value)}
          />
        </label>
      </div>
      <AudiencePicker
        mode={audienceMode}
        setMode={setAudienceMode}
        selected={recipients}
        setSelected={setRecipients}
      />
      {item && <AttachmentSection announcementId={item.id} attachments={item.attachments ?? []} />}
      {audienceMode === 'USERS' && recipients.length === 0 && (
        <p role="alert" className="text-sm text-destructive">
          حداقل یک مخاطب انتخاب کنید.
        </p>
      )}
      {invalidWindow && (
        <p role="alert" className="text-sm text-destructive">
          پایان نمایش باید بعد از شروع باشد.
        </p>
      )}
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <div className="flex flex-wrap gap-3">
        <Button type="submit" disabled={busy || !title.trim() || !body.trim() || invalidWindow}>
          {busy ? 'در حال ذخیره...' : 'ذخیره پیش‌نویس'}
        </Button>
        <Button
          type="button"
          className="border border-border bg-background text-foreground hover:bg-muted"
          disabled={busy}
          onClick={onCancel}
        >
          انصراف
        </Button>
      </div>
    </form>
  );
}

/** Audience selector — GROUPS shown as unavailable until the directory contract lands. */
function AudiencePicker({
  mode,
  setMode,
  selected,
  setSelected,
}: {
  mode: AudienceMode;
  setMode: (m: AudienceMode) => void;
  selected: DirectoryMember[];
  setSelected: (m: DirectoryMember[]) => void;
}) {
  const [query, setQuery] = React.useState('');
  const [results, setResults] = React.useState<DirectoryMember[]>([]);
  const [searching, setSearching] = React.useState(false);
  React.useEffect(() => {
    if (mode !== 'USERS' || query.trim().length < 2) {
      // Cleared one microtask later rather than synchronously in the effect body
      // (`react-hooks/set-state-in-effect`): a too-short query renders no results either way,
      // and the `cancelled` flag keeps a stale clear from landing after the query grew again.
      let cancelled = false;
      void Promise.resolve().then(() => {
        if (!cancelled) setResults([]);
      });
      return () => {
        cancelled = true;
      };
    }
    const timer = setTimeout(() => {
      setSearching(true);
      fetchDirectory({ q: query.trim(), limit: 8 })
        .then((r) => setResults(r.items))
        .catch(() => setResults([]))
        .finally(() => setSearching(false));
    }, 300);
    return () => clearTimeout(timer);
  }, [query, mode]);

  const add = (m: DirectoryMember) => {
    if (!selected.some((s) => s.id === m.id)) setSelected([...selected, m]);
    setQuery('');
    setResults([]);
  };
  const remove = (id: string) => setSelected(selected.filter((s) => s.id !== id));

  return (
    <fieldset className="space-y-3 rounded-xl border border-border p-4">
      <legend className="px-1 text-sm font-medium">مخاطبان اطلاعیه</legend>
      <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="انتخاب مخاطب">
        {(['ALL', 'USERS', 'GROUPS'] as const).map((m) => (
          <label
            key={m}
            className={`cursor-pointer rounded-full border px-4 py-1.5 text-sm ${mode === m ? 'border-primary bg-primary/10 font-semibold' : 'border-border'} ${m === 'GROUPS' ? 'opacity-50' : ''}`}
          >
            <input
              type="radio"
              name="audience"
              value={m}
              checked={mode === m}
              disabled={m === 'GROUPS'}
              onChange={() => setMode(m)}
              className="sr-only"
            />
            {AUDIENCE_LABELS[m]}
          </label>
        ))}
      </div>
      {mode === 'GROUPS' && (
        <p className="text-xs text-muted-foreground">
          انتخاب گروه سازمانی فعلاً در دسترس نیست؛ اتصال دایرکتوری سازمان هنوز فعال نشده است.
        </p>
      )}
      {mode === 'USERS' && (
        <div className="space-y-2">
          {selected.length > 0 && (
            <ul className="flex flex-wrap gap-2" aria-label="مخاطبان انتخاب‌شده">
              {selected.map((m) => (
                <li
                  key={m.id}
                  className="flex items-center gap-1 rounded-full bg-muted px-3 py-1 text-xs"
                >
                  {[m.firstName, m.lastName].filter(Boolean).join(' ') || m.email}
                  <button
                    type="button"
                    aria-label={`حذف ${m.email}`}
                    className="text-muted-foreground hover:text-destructive"
                    onClick={() => remove(m.id)}
                  >
                    ×
                  </button>
                </li>
              ))}
            </ul>
          )}
          <Input
            type="search"
            placeholder="جست‌وجوی کارمند (نام یا ایمیل)..."
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            aria-label="جست‌وجوی مخاطب"
          />
          {searching && <p className="text-xs text-muted-foreground">در حال جست‌وجو...</p>}
          {results.length > 0 && (
            <ul
              className="max-h-48 space-y-1 overflow-y-auto rounded-lg border border-border p-2"
              role="listbox"
            >
              {results.map((m) => (
                <li key={m.id}>
                  <button
                    type="button"
                    role="option"
                    aria-selected="false"
                    className="w-full rounded-md px-3 py-2 text-start text-sm hover:bg-muted"
                    onClick={() => add(m)}
                  >
                    {[m.firstName, m.lastName].filter(Boolean).join(' ') || m.email}
                    {m.jobTitle ? ` — ${m.jobTitle}` : ''}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </fieldset>
  );
}

/** Attachment list + upload for an existing draft (needs a persisted announcement id). */
function AttachmentSection({
  announcementId,
  attachments: initial,
}: {
  announcementId: string;
  attachments: AnnouncementAttachment[];
}) {
  const [items, setItems] = React.useState<AnnouncementAttachment[]>(initial);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  async function onPick(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file || busy) return;
    setBusy(true);
    setError(null);
    try {
      const added = await uploadAnnouncementAttachment(announcementId, file);
      setItems((prev) => [...prev, added]);
    } catch (failure) {
      setError(failureMessage(failure));
    } finally {
      setBusy(false);
    }
  }
  async function remove(att: AnnouncementAttachment) {
    setBusy(true);
    setError(null);
    try {
      await removeAnnouncementAttachment(att.id);
      setItems((prev) => prev.filter((a) => a.id !== att.id));
    } catch (failure) {
      setError(failureMessage(failure));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="space-y-2 rounded-xl border border-dashed border-border p-4">
      <p className="text-sm font-medium">پیوست‌ها</p>
      {items.length > 0 && (
        <ul className="space-y-1">
          {items.map((a) => (
            <li key={a.id} className="flex items-center justify-between gap-2 text-sm">
              <span className="min-w-0 truncate">
                {a.fileName}{' '}
                <span className="text-xs text-muted-foreground">
                  ({toPersianDigits(Math.ceil(a.sizeBytes / 1024))} KB)
                </span>
              </span>
              <button
                type="button"
                className="text-xs text-destructive hover:underline"
                disabled={busy}
                onClick={() => void remove(a)}
              >
                حذف
              </button>
            </li>
          ))}
        </ul>
      )}
      <label className="inline-block cursor-pointer text-sm font-medium text-primary hover:underline">
        <input
          type="file"
          className="sr-only"
          disabled={busy}
          onChange={(e) => void onPick(e)}
          accept=".pdf,.png,.jpg,.jpeg,.webp,.docx,.xlsx,.pptx,.txt,.csv"
        />
        {busy ? 'در حال بار‌گذاری...' : 'افزودن پیوست'}
      </label>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}

/** Read report toggle + panel for PUBLISHED announcements (managers only). */
function ReadReportToggle({ id }: { id: string }) {
  const [open, setOpen] = React.useState(false);
  return (
    <>
      <Button
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="h-8 flex-1 gap-1.5 rounded-lg px-3 text-xs font-semibold"
      >
        <BarChart3 className="h-3.5 w-3.5" aria-hidden="true" />
        {open ? 'بستن گزارش' : 'گزارش مطالعه'}
      </Button>
      {/* basis-full drops the panel below the button row while the buttons
        stay on one line — the wrap container above carries it. */}
      {open && (
        <div className="w-full basis-full">
          <ReadReportPanel id={id} />
        </div>
      )}
    </>
  );
}

function ReadReportPanel({ id }: { id: string }) {
  const [page, setPage] = React.useState(1);
  const [filter, setFilter] = React.useState<'all' | 'read' | 'unread'>('all');
  const [q, setQ] = React.useState('');
  const [data, setData] = React.useState<ReadReport | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [loading, setLoading] = React.useState(true);
  React.useEffect(() => {
    // Published a microtask later rather than synchronously in the effect body
    // (`react-hooks/set-state-in-effect`), matching the convention the production views already
    // use: it is on before the debounced read can start.
    let cancelled = false;
    void Promise.resolve().then(() => {
      if (!cancelled) setLoading(true);
    });
    const t = setTimeout(
      () => {
        fetchReadReport(id, page, filter, q)
          .then(setData)
          .catch((f) => setError(failureMessage(f)))
          .finally(() => setLoading(false));
      },
      q ? 300 : 0
    );
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [id, page, filter, q]);

  if (error)
    return (
      <p role="alert" className="mt-2 text-sm text-destructive">
        {error}
      </p>
    );
  if (loading && !data)
    return <p className="mt-2 text-sm text-muted-foreground">در حال دریافت گزارش...</p>;
  if (!data) return null;
  if (!data.resolvable)
    return (
      <p className="mt-2 rounded-xl border border-dashed border-border p-4 text-sm text-muted-foreground">
        گزارش مخاطبان گروه‌محور تا اتصال دایرکتوری سازمان در دسترس نیست — لیست گیرندگان قابل‌محاسبهٔ
        معتبر وجود ندارد.
      </p>
    );

  const total = data.filteredTotal ?? data.total;
  return (
    <div
      className="mt-3 space-y-3 rounded-xl border border-border bg-muted/10 p-4"
      aria-label="گزارش مطالعه"
    >
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <span className="rounded-full bg-muted px-3 py-1">کل: {toPersianDigits(data.total)}</span>
        <span className="rounded-full bg-emerald-500/10 px-3 py-1 text-emerald-700 dark:text-emerald-400">
          خوانده: {toPersianDigits(data.read)}
        </span>
        <span className="rounded-full bg-muted px-3 py-1">
          نخوانده: {toPersianDigits(data.unread)}
        </span>
        <Input
          type="search"
          className="h-8 w-56 text-xs"
          placeholder="جست‌وجوی نام یا ایمیل..."
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setPage(1);
          }}
          aria-label="جست‌وجوی گیرنده"
        />
        <div className="flex gap-1" role="group" aria-label="فیلتر وضعیت">
          {(['all', 'read', 'unread'] as const).map((f) => (
            <button
              key={f}
              type="button"
              className={`rounded-full px-3 py-1 text-xs ${filter === f ? 'bg-primary/10 font-semibold text-primary' : 'text-muted-foreground hover:bg-muted'}`}
              onClick={() => {
                setFilter(f);
                setPage(1);
              }}
            >
              {f === 'all' ? 'همه' : f === 'read' ? 'خوانده' : 'نخوانده'}
            </button>
          ))}
        </div>
      </div>
      {data.items.length === 0 ? (
        <p className="text-sm text-muted-foreground">موردی یافت نشد.</p>
      ) : (
        <ul className="divide-y divide-border text-sm">
          {data.items.map((r) => (
            <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <span className="min-w-0 truncate">
                {r.name ?? r.email} <span className="text-xs text-muted-foreground">{r.email}</span>
              </span>
              {r.readAt ? (
                <span className="text-xs text-emerald-700 dark:text-emerald-400">
                  خوانده — {formatNotificationTime(r.readAt)}
                </span>
              ) : (
                <span className="text-xs text-muted-foreground">نخوانده</span>
              )}
            </li>
          ))}
        </ul>
      )}
      <div className="flex items-center justify-between text-xs text-muted-foreground">
        <span>صفحه {toPersianDigits(page)}</span>
        <div className="flex gap-2">
          <button
            type="button"
            className="hover:text-foreground"
            disabled={page <= 1}
            onClick={() => setPage(page - 1)}
          >
            قبلی
          </button>
          <button
            type="button"
            className="hover:text-foreground"
            disabled={page * data.pageSize >= total}
            onClick={() => setPage(page + 1)}
          >
            بعدی
          </button>
        </div>
      </div>
    </div>
  );
}

function localTime(iso: string) {
  const date = new Date(iso);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}
