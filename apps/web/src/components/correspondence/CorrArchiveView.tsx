'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import {
  Archive,
  ArrowLeft,
  ArrowRight,
  ChevronDown,
  Cloud,
  Download,
  FileText,
  FolderInput,
  FolderOpen,
  Hash,
  Info,
  LayoutGrid,
  List,
  Loader2,
  Lock,
  Paperclip,
  Plus,
  Search,
  ShieldCheck,
  Trash2,
  Undo2,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { useReloadToken } from '@/hooks/use-reload-token';
import { toPersianDigits } from '@/lib/calendar-api';
import {
  archiveLetter,
  corrUserName,
  createArchiveFolder,
  deleteArchiveFolder,
  fetchArchiveSummary,
  formatCorrDate,
  listArchive,
  listArchiveFolders,
  unarchiveLetter,
  URGENCY_LABELS,
  type CorrArchiveEntry,
  type CorrArchiveFolder,
  type CorrArchiveSummary,
  type LetterUrgency,
} from '@/lib/correspondence-api';
import { ClassificationBadge, UrgencyBadge } from './CorrBadges';

const PAGE_LIMIT = 24;

type ViewMode = 'grid' | 'list';
type SortOrder = 'archivedAt_desc' | 'archivedAt_asc' | 'subject_asc';

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024 * 1024)
    return `${toPersianDigits((bytes / 1024 / 1024 / 1024).toFixed(1))} گیگابایت`;
  if (bytes >= 1024 * 1024) return `${toPersianDigits((bytes / 1024 / 1024).toFixed(1))} مگابایت`;
  if (bytes >= 1024) return `${toPersianDigits(Math.round(bytes / 1024))} کیلوبایت`;
  return `${toPersianDigits(bytes)} بایت`;
}

function fileKind(mime: string): string {
  if (mime.includes('pdf')) return 'PDF';
  if (mime.includes('zip')) return 'ZIP';
  if (mime.includes('sheet') || mime.includes('excel')) return 'XLSX';
  if (mime.startsWith('image/')) return 'IMG';
  return mime.split('/')[1]?.toUpperCase().slice(0, 5) ?? 'FILE';
}

/**
 * «بایگانی مکاتبات» — Stitch corporate redesign. Folders are per-user server
 * rows; letters are per-user archive ENTRIES whose canonical letter is never
 * destroyed. Every number on the page is real: the KPI strip reads
 * `GET /correspondence/archive/summary` (caller-scoped), the folder counts
 * come from `archive/folders`, the tag chips are the server's top archived
 * categories, and the toolbar's search/urgency/sort all ride the real
 * `GET /correspondence/archive` query — nothing is filtered in the browser.
 */
export function CorrArchiveView() {
  const router = useRouter();
  const [folders, setFolders] = React.useState<CorrArchiveFolder[]>([]);
  const [activeFolder, setActiveFolder] = React.useState<string | null>(null);
  const [summary, setSummary] = React.useState<CorrArchiveSummary | null>(null);
  const [entries, setEntries] = React.useState<CorrArchiveEntry[]>([]);
  const [hasMore, setHasMore] = React.useState(false);
  const [isLoading, setIsLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  const [actionError, setActionError] = React.useState<string | null>(null);
  const [newFolderName, setNewFolderName] = React.useState('');
  const [isBusy, setIsBusy] = React.useState(false);
  const [search, setSearch] = React.useState('');
  const [debouncedSearch, setDebouncedSearch] = React.useState('');
  const [urgency, setUrgency] = React.useState<'' | LetterUrgency>('');
  const [tagFilter, setTagFilter] = React.useState<string | null>(null);
  const [order, setOrder] = React.useState<SortOrder>('archivedAt_desc');
  const [viewMode, setViewMode] = React.useState<ViewMode>('grid');
  const [cursorStack, setCursorStack] = React.useState<(string | undefined)[]>([undefined]);
  const { token: reloadToken, reload } = useReloadToken(setIsLoading, setError);
  const [confirmDeleteFolder, setConfirmDeleteFolder] = React.useState<string | null>(null);
  const [confirmUnarchive, setConfirmUnarchive] = React.useState<string | null>(null);
  const [moveFor, setMoveFor] = React.useState<string | null>(null);
  const [moveTarget, setMoveTarget] = React.useState('');
  const newFolderRef = React.useRef<HTMLInputElement>(null);

  React.useEffect(() => {
    const handle = window.setTimeout(() => {
      setDebouncedSearch(search.trim());
      setCursorStack([undefined]);
    }, 400);
    return () => window.clearTimeout(handle);
  }, [search]);

  React.useEffect(() => {
    let active = true;
    listArchiveFolders()
      .then((rows) => {
        if (active) setFolders(rows);
      })
      .catch(() => {
        /* folder load failure keeps the unfiled view usable */
      });
    return () => {
      active = false;
    };
  }, [reloadToken]);

  React.useEffect(() => {
    let active = true;
    fetchArchiveSummary()
      .then((result) => {
        if (active) setSummary(result);
      })
      .catch(() => {
        /* KPIs must never block the archive list itself */
      });
    return () => {
      active = false;
    };
  }, [reloadToken]);

  React.useEffect(() => {
    let active = true;
    listArchive(activeFolder, {
      limit: PAGE_LIMIT,
      ...(debouncedSearch ? { q: debouncedSearch } : {}),
      ...(urgency ? { urgency } : {}),
      ...(tagFilter ? { category: tagFilter } : {}),
      order,
      ...(cursorStack[cursorStack.length - 1]
        ? { cursor: cursorStack[cursorStack.length - 1] }
        : {}),
    })
      .then((result) => {
        if (!active) return;
        setEntries(result.items);
        setHasMore(result.hasMore);
      })
      .catch((err: unknown) => {
        if (active) setError(err instanceof Error ? err.message : 'خواندن بایگانی ناموفق بود.');
      })
      .finally(() => {
        if (active) setIsLoading(false);
      });
    return () => {
      active = false;
    };
  }, [activeFolder, debouncedSearch, urgency, tagFilter, order, cursorStack, reloadToken]);

  const withBusy = (action: () => Promise<unknown>) => async () => {
    setActionError(null);
    setIsBusy(true);
    try {
      await action();
      reload();
    } catch (err: unknown) {
      setActionError(err instanceof Error ? err.message : 'اقدام ناموفق بود.');
    } finally {
      setIsBusy(false);
      setConfirmDeleteFolder(null);
      setConfirmUnarchive(null);
    }
  };

  const openFolder = (folderId: string | null) => {
    setActiveFolder(folderId);
    setIsLoading(true);
    setError(null);
    setCursorStack([undefined]);
  };

  const doCreateFolder = async () => {
    const name = newFolderName.trim();
    if (!name) return;
    setActionError(null);
    setIsBusy(true);
    try {
      await createArchiveFolder({ name });
      setNewFolderName('');
      reload();
    } catch (err: unknown) {
      setActionError(err instanceof Error ? err.message : 'ایجاد پوشه ناموفق بود.');
    } finally {
      setIsBusy(false);
    }
  };

  const activeFolderName =
    folders.find((folder) => folder.id === activeFolder)?.name ?? 'بدون پوشه';

  const doMove = async (entry: CorrArchiveEntry) => {
    setActionError(null);
    setIsBusy(true);
    try {
      await archiveLetter(entry.letterId, moveTarget || null);
      setMoveFor(null);
      setMoveTarget('');
      reload();
    } catch (err: unknown) {
      setActionError(err instanceof Error ? err.message : 'انتقال نامه ناموفق بود.');
    } finally {
      setIsBusy(false);
    }
  };

  const handleExport = () => {
    const header = 'شماره,موضوع,فرستنده,دسته‌بندی,فوریت,طبقه‌بندی,پوشه,تاریخ بایگانی,پیوست';
    const folderName = (id: string | null) =>
      folders.find((folder) => folder.id === id)?.name ?? 'بدون پوشه';
    const lines = entries.map((entry) =>
      [
        entry.letter.letterNumber ?? '',
        `"${entry.letter.subject.replace(/"/g, '""')}"`,
        corrUserName(entry.letter.sender),
        entry.letter.category ?? '',
        entry.letter.urgency,
        entry.letter.classification,
        folderName(entry.folderId),
        formatCorrDate(entry.archivedAt),
        String(entry.letter.attachmentCount),
      ].join(',')
    );
    const blob = new Blob([`﻿${header}\n${lines.join('\n')}`], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `corr-archive-${Date.now()}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  };

  const storagePct =
    summary && summary.storageQuotaBytes > 0
      ? Math.min(100, Math.round((summary.storageBytes / summary.storageQuotaBytes) * 100))
      : 0;

  const unfiledCount = Math.max(
    0,
    (summary?.total ?? entries.length) - folders.reduce((sum, folder) => sum + folder.entryCount, 0)
  );

  const entryCard = (entry: CorrArchiveEntry) => {
    const moving = moveFor === entry.id;
    return (
      <article
        key={entry.id}
        className="rounded-xl border border-border/80 bg-secondary/20 p-4 transition hover:border-primary/30"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded-md border border-blue-400/25 bg-blue-500/10 px-1.5 py-0.5 font-sans text-[10px] font-semibold text-blue-600 dark:text-blue-300 tabular-nums">
                {entry.letter.letterNumber ?? '—'}
              </span>
              {entry.letter.classification !== 'NORMAL' && (
                <ClassificationBadge classification={entry.letter.classification} />
              )}
              <UrgencyBadge urgency={entry.letter.urgency} />
              {entry.letter.signed && (
                <span className="rounded-full border border-emerald-400/25 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-semibold text-emerald-600 dark:text-emerald-300">
                  نسخه تأیید شده سند
                </span>
              )}
            </div>
            <h3 className="mt-2 text-[13px] font-bold leading-6 text-foreground">
              {entry.letter.subject}
            </h3>
          </div>
          <FileText className="size-8 shrink-0 text-muted-foreground/40" aria-hidden="true" />
        </div>
        <div className="mt-3 grid grid-cols-2 gap-x-3 gap-y-1.5 text-[11px] text-muted-foreground">
          <span>فرستنده: {corrUserName(entry.letter.sender)}</span>
          <span className="text-left tabular-nums">
            تاریخ بایگانی: {formatCorrDate(entry.archivedAt)}
          </span>
          {entry.letter.firstAttachment && (
            <span className="col-span-2 inline-flex items-center gap-1.5 tabular-nums">
              <Paperclip className="size-3 text-rose-400" aria-hidden="true" />
              پیوست: {entry.letter.firstAttachment.fileName} (
              {fileKind(entry.letter.firstAttachment.mimeType)} ،{' '}
              {formatBytes(entry.letter.firstAttachment.size)})
            </span>
          )}
        </div>
        {moving ? (
          <div className="mt-3 flex items-center gap-1.5 border-t border-border/60 pt-3">
            <select
              aria-label={`پوشه مقصد برای ${entry.letter.subject}`}
              value={moveTarget}
              onChange={(event) => setMoveTarget(event.target.value)}
              className="h-8 flex-1 rounded-lg border border-border bg-background px-2 text-[11px] text-foreground outline-none"
            >
              <option value="">بدون پوشه</option>
              {folders.map((folder) => (
                <option key={folder.id} value={folder.id}>
                  {folder.name}
                </option>
              ))}
            </select>
            <button
              type="button"
              disabled={isBusy}
              onClick={() => void doMove(entry)}
              className="rounded-lg bg-primary px-3 py-1.5 text-[11px] font-bold text-primary-foreground disabled:opacity-60"
            >
              انتقال
            </button>
            <button
              type="button"
              onClick={() => {
                setMoveFor(null);
                setMoveTarget('');
              }}
              className="rounded-lg border border-border px-3 py-1.5 text-[11px]"
            >
              لغو
            </button>
          </div>
        ) : (
          <div className="mt-3 flex items-center gap-2 border-t border-border/60 pt-3">
            <button
              type="button"
              onClick={() => router.push(`/home/correspondence/${entry.letterId}`)}
              className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-primary/15 px-3 py-2 text-[11px] font-semibold text-primary transition hover:bg-primary/25"
            >
              مشاهده سند
            </button>
            <button
              type="button"
              aria-label={`تغییر پوشه ${entry.letter.subject}`}
              disabled={isBusy || folders.length === 0}
              onClick={() => {
                setMoveFor(entry.id);
                setMoveTarget(entry.folderId ?? '');
              }}
              className="inline-flex items-center gap-1.5 rounded-lg border border-border px-3 py-2 text-[11px] text-muted-foreground transition hover:bg-secondary disabled:opacity-40"
            >
              <FolderInput className="size-3.5" aria-hidden="true" />
              تغییر پوشه
            </button>
            {confirmUnarchive === entry.id ? (
              <span className="flex items-center gap-1">
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => void withBusy(() => unarchiveLetter(entry.letterId))()}
                  className="rounded-lg border border-destructive/40 px-2 py-2 text-[10px] font-bold text-destructive disabled:opacity-60"
                >
                  برداشتن؟
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmUnarchive(null)}
                  className="rounded-lg border border-border px-2 py-2 text-[10px]"
                >
                  خیر
                </button>
              </span>
            ) : (
              <button
                type="button"
                aria-label={`برداشتن ${entry.letter.subject} از بایگانی`}
                disabled={isBusy}
                onClick={() => setConfirmUnarchive(entry.id)}
                className="grid size-9 place-items-center rounded-lg border border-border text-muted-foreground transition hover:bg-destructive/10 hover:text-destructive disabled:opacity-40"
              >
                <Undo2 className="size-3.5" aria-hidden="true" />
              </button>
            )}
          </div>
        )}
      </article>
    );
  };

  return (
    <div dir="rtl" className="mx-auto w-full max-w-7xl space-y-6 px-4 py-6 sm:px-6 font-sans">
      {/* ---------- Header ---------- */}
      <header className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex items-start gap-3">
          <span className="grid size-12 shrink-0 place-items-center rounded-xl gradient-primary text-white shadow-glow">
            <Archive className="size-5" aria-hidden="true" />
          </span>
          <div>
            <div className="flex flex-wrap items-center gap-2.5">
              <h1 className="text-xl font-bold text-foreground lg:text-2xl">بایگانی مکاتبات</h1>
              <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-400/25 bg-emerald-500/10 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-600 dark:text-emerald-300">
                <span className="size-1.5 rounded-full bg-emerald-500" aria-hidden="true" />
                همگام‌سازی ابری فعال
              </span>
            </div>
            <p className="mt-1 max-w-xl text-xs leading-5 text-muted-foreground">
              بایگانی هر کاربر جداگانه است؛ برداشتن نامه از بایگانی هرگز نسخه اصلی را حذف نمی‌کند.
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleExport}
            disabled={entries.length === 0}
            className="inline-flex h-10 items-center gap-2 rounded-xl border border-border bg-card px-4 text-xs font-semibold text-foreground transition hover:bg-secondary disabled:opacity-40"
          >
            <Download className="size-4" aria-hidden="true" />
            خروجی و بکاپ اسناد
          </button>
          <button
            type="button"
            onClick={() => newFolderRef.current?.focus()}
            className="gradient-primary inline-flex h-10 items-center gap-2 rounded-xl px-4 text-xs font-bold text-white shadow-glow transition hover:opacity-90"
          >
            <Plus className="size-4" aria-hidden="true" />
            ایجاد پوشه جدید
          </button>
        </div>
      </header>

      {/* ---------- KPI strip ---------- */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <div className="rounded-2xl border border-border bg-card p-4">
          <div className="flex items-start justify-between">
            <div>
              <div className="text-[11px] text-muted-foreground">کل اسناد بایگانی‌شده</div>
              <div className="mt-2 text-2xl font-bold text-foreground tabular-nums">
                {summary ? toPersianDigits(summary.total.toLocaleString('en-US')) : '—'}{' '}
                <span className="text-xs font-normal text-muted-foreground">سند</span>
              </div>
            </div>
            <span className="grid size-10 place-items-center rounded-xl bg-blue-500/15 text-blue-400">
              <FileText className="size-5" aria-hidden="true" />
            </span>
          </div>
          <div className="mt-2 text-[10.5px] font-medium text-emerald-500 tabular-nums">
            {summary?.monthDeltaPct !== null && summary?.monthDeltaPct !== undefined
              ? `٪${toPersianDigits(Math.abs(summary.monthDeltaPct))} ${
                  summary.monthDeltaPct >= 0 ? 'بیشتر' : 'کمتر'
                } از ماه گذشته`
              : '—'}
          </div>
        </div>
        <div className="rounded-2xl border border-border bg-card p-4">
          <div className="flex items-start justify-between">
            <div>
              <div className="text-[11px] text-muted-foreground">دسته‌بندی‌ها و پوشه‌ها</div>
              <div className="mt-2 text-2xl font-bold text-foreground tabular-nums">
                {summary ? toPersianDigits(summary.folderCount) : '—'}{' '}
                <span className="text-xs font-normal text-muted-foreground">پوشه کاری</span>
              </div>
            </div>
            <span className="grid size-10 place-items-center rounded-xl bg-amber-500/15 text-amber-400">
              <FolderOpen className="size-5" aria-hidden="true" />
            </span>
          </div>
          <div className="mt-2 text-[10.5px] text-muted-foreground tabular-nums">
            {summary
              ? `شامل ${toPersianDigits(summary.confidentialFolderCount)} پوشه محرمانه`
              : '—'}
          </div>
        </div>
        <div className="rounded-2xl border border-border bg-card p-4">
          <div className="flex items-start justify-between">
            <div>
              <div className="text-[11px] text-muted-foreground">فضای ذخیره‌سازی ابری</div>
              <div className="mt-2 text-2xl font-bold text-foreground tabular-nums">
                {summary ? formatBytes(summary.storageBytes).replace(/ .*/, '') : '—'}{' '}
                <span className="text-xs font-normal text-muted-foreground">
                  از {summary ? formatBytes(summary.storageQuotaBytes) : '—'}
                </span>
              </div>
            </div>
            <span className="grid size-10 place-items-center rounded-xl bg-teal-500/15 text-teal-400">
              <Cloud className="size-5" aria-hidden="true" />
            </span>
          </div>
          <div
            role="progressbar"
            aria-valuenow={storagePct}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-label="فضای مصرف‌شده"
            className="mt-3 h-1.5 overflow-hidden rounded-full bg-secondary"
          >
            <div
              className="h-full rounded-full bg-gradient-to-l from-blue-400 to-cyan-400 transition-all"
              style={{ width: `${storagePct}%` }}
            />
          </div>
        </div>
        <div className="rounded-2xl border border-border bg-card p-4">
          <div className="flex items-start justify-between">
            <div>
              <div className="text-[11px] text-muted-foreground">بایگانی شده در ۷ روز گذشته</div>
              <div className="mt-2 text-2xl font-bold text-foreground tabular-nums">
                {summary ? toPersianDigits(summary.last7Days) : '—'}{' '}
                <span className="text-xs font-normal text-muted-foreground">فقره نامه</span>
              </div>
            </div>
            <span className="grid size-10 place-items-center rounded-xl bg-amber-500/15 text-amber-400">
              <Archive className="size-5" aria-hidden="true" />
            </span>
          </div>
          <div className="mt-2 inline-flex items-center gap-1 text-[10.5px] text-blue-400">
            <ShieldCheck className="size-3.5" aria-hidden="true" />
            {summary ? `${toPersianDigits(summary.signedLast7Days)} فقره با امضای ترسیمی` : '—'}
          </div>
        </div>
      </div>

      {actionError && (
        <p
          role="alert"
          className="rounded-xl border border-destructive/30 bg-destructive/5 px-4 py-3 text-xs text-destructive"
        >
          {actionError}
        </p>
      )}

      <div className="grid grid-cols-1 items-start gap-6 xl:grid-cols-12">
        {/* ---------- Right rail: folders ---------- */}
        <aside className="space-y-4 xl:order-2 xl:col-span-4">
          <div className="rounded-2xl border border-border bg-card">
            <div className="flex items-center justify-between border-b border-border/60 p-4">
              <div className="flex items-center gap-2">
                <FolderOpen className="size-4 text-primary" aria-hidden="true" />
                <h3 className="text-sm font-bold text-foreground">پوشه‌های بایگانی شخصی</h3>
              </div>
              <span className="text-[10px] text-muted-foreground tabular-nums">
                مجموع: {toPersianDigits(summary?.folderCount ?? folders.length)} پوشه
              </span>
            </div>
            <div className="space-y-1 p-3">
              <button
                type="button"
                onClick={() => openFolder(null)}
                aria-current={activeFolder === null ? 'true' : undefined}
                className={cn(
                  'flex w-full items-center justify-between rounded-lg px-3 py-2.5 text-xs transition',
                  activeFolder === null
                    ? 'bg-primary font-semibold text-primary-foreground'
                    : 'text-foreground hover:bg-secondary/50'
                )}
              >
                <span className="inline-flex items-center gap-2">
                  <FolderOpen className="size-4" aria-hidden="true" />
                  بدون پوشه
                </span>
                <span
                  className={cn(
                    'grid size-5 place-items-center rounded-full text-[10px] tabular-nums',
                    activeFolder === null ? 'bg-white/20' : 'bg-secondary'
                  )}
                >
                  {toPersianDigits(unfiledCount)}
                </span>
              </button>
              {folders.map((folder) => (
                <div key={folder.id} className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => openFolder(folder.id)}
                    aria-current={activeFolder === folder.id ? 'true' : undefined}
                    className={cn(
                      'flex flex-1 items-center justify-between rounded-lg px-3 py-2.5 text-xs transition',
                      activeFolder === folder.id
                        ? 'bg-primary font-semibold text-primary-foreground'
                        : 'text-foreground hover:bg-secondary/50'
                    )}
                  >
                    <span className="inline-flex min-w-0 items-center gap-2">
                      {folder.name.includes('محرمانه') ? (
                        <Lock className="size-4 shrink-0 text-amber-400" aria-hidden="true" />
                      ) : (
                        <FolderOpen className="size-4 shrink-0" aria-hidden="true" />
                      )}
                      <span className="truncate">{folder.name}</span>
                      {folder.name.includes('محرمانه') && (
                        <span className="rounded-full bg-rose-500/15 px-1.5 py-0.5 text-[9px] font-semibold text-rose-400">
                          ویژه
                        </span>
                      )}
                    </span>
                    <span
                      className={cn(
                        'grid size-5 shrink-0 place-items-center rounded-full text-[10px] tabular-nums',
                        activeFolder === folder.id ? 'bg-white/20' : 'bg-secondary'
                      )}
                    >
                      {toPersianDigits(folder.entryCount)}
                    </span>
                  </button>
                  {confirmDeleteFolder === folder.id ? (
                    <span className="flex shrink-0 gap-1">
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void withBusy(() => deleteArchiveFolder(folder.id))()}
                        className="rounded-md border border-destructive/40 px-1.5 py-1 text-[10px] font-bold text-destructive disabled:opacity-60"
                      >
                        مطمئنم
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteFolder(null)}
                        className="rounded-md border border-border px-1.5 py-1 text-[10px]"
                      >
                        خیر
                      </button>
                    </span>
                  ) : (
                    <button
                      type="button"
                      aria-label={`حذف پوشه ${folder.name}`}
                      disabled={isBusy}
                      onClick={() => setConfirmDeleteFolder(folder.id)}
                      className="grid size-7 shrink-0 place-items-center rounded-md text-muted-foreground transition hover:bg-destructive/10 hover:text-destructive disabled:opacity-60"
                    >
                      <Trash2 className="size-3.5" aria-hidden="true" />
                    </button>
                  )}
                </div>
              ))}
            </div>
            <div className="space-y-3 border-t border-border/60 p-4">
              <div className="flex items-center justify-between">
                <label
                  htmlFor="corr-new-folder"
                  className="text-[11px] font-medium text-muted-foreground"
                >
                  پوشه جدید
                </label>
                <span className="text-[9.5px] text-muted-foreground/70">حداکثر ۲۵ کاراکتر</span>
              </div>
              <div className="flex gap-1.5">
                <input
                  ref={newFolderRef}
                  id="corr-new-folder"
                  type="text"
                  maxLength={25}
                  value={newFolderName}
                  onChange={(event) => setNewFolderName(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') void doCreateFolder();
                  }}
                  placeholder="نام پوشه جدید را وارد کنید…"
                  className="h-10 w-full rounded-xl border border-border bg-background px-3 text-xs text-foreground outline-none transition focus:border-primary/50"
                />
                <button
                  type="button"
                  aria-label="ایجاد پوشه"
                  disabled={isBusy || !newFolderName.trim()}
                  onClick={() => void doCreateFolder()}
                  className="gradient-primary grid size-10 shrink-0 place-items-center rounded-xl text-white transition hover:opacity-90 disabled:opacity-50"
                >
                  <Plus className="size-4" aria-hidden="true" />
                </button>
              </div>
              {summary && summary.topCategories.length > 0 && (
                <div>
                  <div className="mb-2 text-[10.5px] font-medium text-muted-foreground">
                    پرچسب‌های پر‌تکرار در بایگانی:
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {summary.topCategories.map((tag) => (
                      <button
                        key={tag}
                        type="button"
                        onClick={() => {
                          setTagFilter(tagFilter === tag ? null : tag);
                          setCursorStack([undefined]);
                          setIsLoading(true);
                        }}
                        className={cn(
                          'inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[10px] transition',
                          tagFilter === tag
                            ? 'border-primary/50 bg-primary/15 text-primary'
                            : 'border-border bg-secondary/40 text-muted-foreground hover:text-foreground'
                        )}
                      >
                        <Hash className="size-3" aria-hidden="true" />
                        {tag}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>

          <div className="rounded-2xl border border-blue-400/20 bg-blue-500/5 p-4">
            <div className="flex items-start gap-2">
              <Info className="mt-0.5 size-4 shrink-0 text-blue-400" aria-hidden="true" />
              <div>
                <div className="text-xs font-bold text-blue-300">نکته امنیت بایگانی:</div>
                <p className="mt-1 text-[10.5px] leading-5 text-muted-foreground">
                  پوشه‌هایی که علامت قفل دارند برای حساب کاربری شما قفل محرمانه قابل‌مشاهده‌اند و در
                  جستجوی عمومی دبیرخانه مرکزی نمایش داده نمی‌شوند.
                </p>
              </div>
            </div>
          </div>
        </aside>

        {/* ---------- Main: entries ---------- */}
        <section className="space-y-4 xl:order-1 xl:col-span-8">
          <div className="flex flex-wrap items-center gap-3 rounded-2xl border border-border bg-card p-4">
            <div className="relative min-w-[200px] flex-1">
              <Search
                className="pointer-events-none absolute right-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
                aria-hidden="true"
              />
              <input
                type="search"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="جستجو در این پوشه (عنوان، شماره، فرستنده)…"
                aria-label="جستجو در پوشه"
                className="h-10 w-full rounded-xl border border-border bg-background pr-9 pl-3 text-xs text-foreground placeholder:text-muted-foreground/60 outline-none focus:border-primary/50"
              />
            </div>
            <div className="relative">
              <select
                value={urgency}
                onChange={(event) => {
                  setUrgency(event.target.value as '' | LetterUrgency);
                  setCursorStack([undefined]);
                  setIsLoading(true);
                }}
                aria-label="فیلتر فوریت"
                className="h-10 appearance-none rounded-xl border border-border bg-background px-3 pl-8 text-xs text-foreground outline-none focus:border-primary/50"
              >
                <option value="">همهٔ فوریت‌ها</option>
                {(Object.keys(URGENCY_LABELS) as LetterUrgency[]).map((key) => (
                  <option key={key} value={key}>
                    {URGENCY_LABELS[key]}
                  </option>
                ))}
              </select>
              <ChevronDown
                className="pointer-events-none absolute left-3 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground"
                aria-hidden="true"
              />
            </div>
            <span className="hidden text-[11px] text-muted-foreground md:inline">
              نمایش: <span className="font-semibold text-foreground">{activeFolderName}</span>
            </span>
            <div
              className="mr-auto flex items-center rounded-lg border border-border p-0.5"
              role="group"
              aria-label="حالت نمایش"
            >
              <button
                type="button"
                aria-label="نمایش شبکه‌ای"
                aria-pressed={viewMode === 'grid'}
                onClick={() => setViewMode('grid')}
                className={cn(
                  'grid size-8 place-items-center rounded-md transition',
                  viewMode === 'grid'
                    ? 'bg-primary text-primary-foreground'
                    : 'text-muted-foreground hover:text-foreground'
                )}
              >
                <LayoutGrid className="size-4" aria-hidden="true" />
              </button>
              <button
                type="button"
                aria-label="نمایش فهرستی"
                aria-pressed={viewMode === 'list'}
                onClick={() => setViewMode('list')}
                className={cn(
                  'grid size-8 place-items-center rounded-md transition',
                  viewMode === 'list'
                    ? 'bg-primary text-primary-foreground'
                    : 'text-muted-foreground hover:text-foreground'
                )}
              >
                <List className="size-4" aria-hidden="true" />
              </button>
            </div>
          </div>

          <div className="rounded-2xl border border-border bg-card">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border/60 p-4">
              <div className="flex flex-wrap items-center gap-2">
                <span className="size-2 rounded-full bg-primary" aria-hidden="true" />
                <h3 className="text-sm font-bold text-foreground">
                  نامه‌های موجود در «{activeFolderName}»
                </h3>
                {!isLoading && (
                  <span className="rounded-full border border-border bg-secondary/50 px-2 py-0.5 text-[10px] text-muted-foreground tabular-nums">
                    {toPersianDigits(entries.length)} مورد فعال
                  </span>
                )}
              </div>
              <label className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                مرتب‌سازی:
                <select
                  value={order}
                  onChange={(event) => {
                    setOrder(event.target.value as SortOrder);
                    setCursorStack([undefined]);
                    setIsLoading(true);
                  }}
                  aria-label="مرتب‌سازی نامه‌های بایگانی"
                  className="h-8 rounded-lg border border-border bg-background px-2 text-[11px] text-foreground outline-none"
                >
                  <option value="archivedAt_desc">جدیدترین زمان بایگانی</option>
                  <option value="archivedAt_asc">قدیمی‌ترین زمان بایگانی</option>
                  <option value="subject_asc">موضوع (الف تا ی)</option>
                </select>
              </label>
            </div>

            {error && (
              <div
                role="alert"
                className="m-4 rounded-xl border border-destructive/30 bg-destructive/5 p-4 text-xs text-destructive"
              >
                {error}
                <button
                  type="button"
                  className="mr-2 underline"
                  onClick={() => {
                    setError(null);
                    setIsLoading(true);
                    reload();
                  }}
                >
                  تلاش دوباره
                </button>
              </div>
            )}

            {isLoading && (
              <div className="grid place-items-center p-16">
                <Loader2
                  className="size-6 animate-spin text-muted-foreground"
                  aria-label="در حال بار‌گذاری"
                />
              </div>
            )}

            {!isLoading && !error && entries.length === 0 && (
              <div className="flex flex-col items-center gap-4 p-14 text-center">
                <span className="relative grid size-24 place-items-center rounded-3xl border border-primary/20 bg-primary/5">
                  <Archive className="size-10 text-primary/60" aria-hidden="true" />
                  <span className="absolute -top-1.5 -left-1.5 grid size-6 place-items-center rounded-full bg-primary text-[10px] font-bold text-primary-foreground">
                    ۰
                  </span>
                </span>
                <div>
                  <p className="text-base font-bold text-foreground">
                    در «{activeFolderName}» نامه‌ای بایگانی نشده است.
                  </p>
                  <p className="mx-auto mt-2 max-w-md text-[11.5px] leading-6 text-muted-foreground">
                    می‌توانید با کشیدن و رها کردن مکاتبات، یا از طریق منوی کارتابل ورودی و خروجی،
                    نامه‌های مورد نظر را به این بایگانی اضافه کنید.
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => router.push('/home/correspondence')}
                    className="inline-flex items-center gap-2 rounded-xl border border-border bg-card px-4 py-2.5 text-xs font-semibold text-foreground transition hover:bg-secondary"
                  >
                    <ArrowLeft className="size-3.5" aria-hidden="true" />
                    مشاهده کارتابل نامه‌ها
                  </button>
                </div>
              </div>
            )}

            {!isLoading && !error && entries.length > 0 && (
              <div
                className={cn(
                  'p-4',
                  viewMode === 'grid' ? 'grid grid-cols-1 gap-4 md:grid-cols-2' : 'space-y-3'
                )}
              >
                {entries.map((entry) => entryCard(entry))}
              </div>
            )}

            {!isLoading && !error && entries.length > 0 && (
              <div className="flex items-center justify-between border-t border-border/60 px-4 py-3">
                <span className="text-[11px] text-muted-foreground tabular-nums">
                  صفحه {toPersianDigits(cursorStack.length)}
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setCursorStack((prev) => prev.slice(0, -1))}
                    disabled={cursorStack.length <= 1}
                    aria-label="صفحه قبلی"
                    className="grid size-8 place-items-center rounded-lg border border-border text-muted-foreground transition hover:bg-secondary disabled:opacity-40"
                  >
                    <ArrowRight className="size-4" aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const last = entries[entries.length - 1];
                      if (last) setCursorStack((prev) => [...prev, last.id]);
                    }}
                    disabled={!hasMore}
                    aria-label="صفحه بعدی"
                    className="grid size-8 place-items-center rounded-lg border border-border text-muted-foreground transition hover:bg-secondary disabled:opacity-40"
                  >
                    <ArrowLeft className="size-4" aria-hidden="true" />
                  </button>
                </div>
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
