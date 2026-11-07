'use client';

import * as React from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowRight, Loader2, Paperclip, Send, UploadCloud, X } from 'lucide-react';

import { CoreApiError } from '@/lib/core-http';
import { fetchDirectory, directoryFullName, type DirectoryMember } from '@/lib/directory-api';
import {
  MAX_TICKET_BODY,
  MAX_TICKET_SUBJECT,
  TICKET_ATTACHMENT_ACCEPT,
  TICKET_PRIORITY_LABELS,
  TICKET_TYPE_LABELS,
  createTicket,
  formatAttachmentSize,
  uploadTicketAttachment,
  validateTicketAttachment,
  type TicketPriority,
  type TicketType,
} from '@/lib/support-api';
import { cn } from '@/lib/utils';
import { CoreError } from './CoreStates';

/**
 * New-ticket form — the Stitch "create ticket" layout over the REAL contract: type,
 * priority, subject, body, optional CC recipients and optional multi-file attachments.
 * No decorative controls: no fake departments, no CC-by-email, no save-draft button and
 * no SLA promises — none of those exist in the backend.
 *
 * ATTACHMENT LIFECYCLE: files are only validated while composing. Uploads run AFTER
 * `POST /tickets` returns the real ticket id — the backend's attachment route requires
 * an existing, visible ticket — and each file is reported individually. A ticket that
 * exists with failed uploads is NOT a failed ticket: the failure panel offers retry on
 * the failed files only, so retrying can never mint a second ticket.
 */

type PendingFile = { key: string; file: File; error: string | null };
type UploadState = 'idle' | 'creating' | 'uploading' | 'partial' | 'done';

const fileKey = (f: File) => `${f.name}:${f.size}:${f.lastModified}`;

export function CoreTicketCreateView() {
  const router = useRouter();

  const [type, setType] = React.useState<TicketType>('SUPPORT');
  const [priority, setPriority] = React.useState<TicketPriority>('NORMAL');
  const [subject, setSubject] = React.useState('');
  const [body, setBody] = React.useState('');

  // CC recipients — real directory members of THIS tenant, chips before submit.
  const [ccQuery, setCcQuery] = React.useState('');
  const [ccOptions, setCcOptions] = React.useState<DirectoryMember[]>([]);
  const [ccSelected, setCcSelected] = React.useState<DirectoryMember[]>([]);
  const [ccLoading, setCcLoading] = React.useState(false);

  const [files, setFiles] = React.useState<PendingFile[]>([]);
  const [dragActive, setDragActive] = React.useState(false);
  const fileInputRef = React.useRef<HTMLInputElement | null>(null);

  const [uploadState, setUploadState] = React.useState<UploadState>('idle');
  const [failedFiles, setFailedFiles] = React.useState<PendingFile[]>([]);
  const [createdTicketId, setCreatedTicketId] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);

  const canSubmit =
    subject.trim().length > 0 &&
    body.trim().length > 0 &&
    uploadState !== 'creating' &&
    uploadState !== 'uploading';

  // Debounced directory search for the CC selector. Self is filtered out — the
  // backend refuses it too, but hiding it avoids an error the user could only hit by
  // trying to copy themselves.
  React.useEffect(() => {
    const q = ccQuery.trim();
    let cancelled = false;
    const timer = setTimeout(() => {
      if (q.length < 2) {
        setCcOptions([]);
        return;
      }
      setCcLoading(true);
      fetchDirectory({ q, limit: 8 })
        .then((result) => {
          if (cancelled) return;
          const selectedIds = new Set(ccSelected.map((m) => m.id));
          setCcOptions(result.items.filter((m) => !selectedIds.has(m.id)));
        })
        .catch(() => {
          if (!cancelled) setCcOptions([]);
        })
        .finally(() => {
          if (!cancelled) setCcLoading(false);
        });
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [ccQuery, ccSelected]);

  const addFiles = (list: FileList | File[] | null) => {
    if (!list?.length) return;
    setFiles((prev) => {
      const existing = new Set(prev.map((p) => p.key));
      const next = [...prev];
      for (const file of Array.from(list)) {
        const key = fileKey(file);
        if (existing.has(key)) continue; // no duplicate pending entries
        existing.add(key);
        next.push({ key, file, error: validateTicketAttachment(file) });
      }
      return next;
    });
  };

  const removeFile = (key: string) => {
    setFiles((prev) => prev.filter((p) => p.key !== key));
  };

  const onDrop = (event: React.DragEvent) => {
    event.preventDefault();
    setDragActive(false);
    addFiles(event.dataTransfer.files);
  };

  /** Uploads one file list against an EXISTING ticket id — never mints a ticket. */
  const uploadFilesFor = async (ticketId: string, pending: PendingFile[]) => {
    const failures: PendingFile[] = [];
    for (const item of pending) {
      if (item.error) {
        failures.push(item);
        continue;
      }
      try {
        await uploadTicketAttachment(ticketId, item.file);
      } catch {
        failures.push({ ...item, error: 'بار‌گذاری این فایل ناموفق بود.' });
      }
    }
    return failures;
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!canSubmit) return;

    setError(null);
    setUploadState('creating');

    let ticket;
    try {
      ticket = await createTicket({
        type,
        priority,
        subject: subject.trim(),
        body: body.trim(),
        ...(ccSelected.length > 0 ? { ccUserIds: ccSelected.map((m) => m.id) } : {}),
      });
    } catch (err: unknown) {
      setError(
        err instanceof CoreApiError || err instanceof Error
          ? err.message
          : 'ثبت تیکت با خطا مواجه شد.'
      );
      setUploadState('idle');
      return;
    }

    // The ticket exists from here on — failures below are upload failures only and
    // the UI must never present this as a lost ticket.
    if (files.filter((f) => !f.error).length === 0) {
      router.push(`/home/support/${ticket.id}`);
      return;
    }

    setCreatedTicketId(ticket.id);
    setUploadState('uploading');
    const failures = await uploadFilesFor(ticket.id, files);
    if (failures.length === 0) {
      router.push(`/home/support/${ticket.id}`);
      return;
    }
    setFailedFiles(failures);
    setUploadState('partial');
  };

  const retryFailed = async () => {
    if (!createdTicketId || failedFiles.length === 0) return;
    setUploadState('uploading');
    const failures = await uploadFilesFor(createdTicketId, failedFiles);
    if (failures.length === 0) {
      router.push(`/home/support/${createdTicketId}`);
      return;
    }
    setFailedFiles(failures);
    setUploadState('partial');
  };

  return (
    <div className="space-y-6">
      <Link
        href="/home/support"
        className="inline-flex items-center gap-1.5 rounded-full border border-border px-4 py-2 text-sm text-primary transition hover:border-primary/50 hover:bg-primary/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <ArrowRight aria-hidden="true" className="h-4 w-4" />
        بازگشت به فهرست تیکت‌ها
      </Link>

      <form
        onSubmit={handleSubmit}
        className="core-card space-y-6 p-core-card"
        data-testid="ticket-form"
      >
        <div>
          <h1 className="text-xl font-bold text-foreground sm:text-2xl">ثبت تیکت پشتیبانی جدید</h1>
          <p className="mt-1.5 max-w-2xl text-sm leading-7 text-muted-foreground">
            درخواست خود را همراه با توضیحات و مستندات موردنیاز ثبت کنید تا تیم پشتیبانی آریا آن را
            بررسی و پیگیری کند. شماره پیگیری پس از ثبت ساخته می‌شود.
          </p>
        </div>

        {error && <CoreError message={error} />}

        {/* Classification — the reference's two-column row. */}
        <div className="grid gap-5 sm:grid-cols-2">
          <div>
            <label htmlFor="ticket-type" className="text-xs font-semibold text-foreground">
              نوع درخواست <span className="text-rose-400">*</span>
            </label>
            <select
              id="ticket-type"
              value={type}
              onChange={(event) => setType(event.target.value as TicketType)}
              className="mt-2 w-full rounded-xl border border-border bg-background px-3 py-2.5 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {(Object.keys(TICKET_TYPE_LABELS) as TicketType[]).map((value) => (
                <option key={value} value={value}>
                  {TICKET_TYPE_LABELS[value]}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="ticket-priority" className="text-xs font-semibold text-foreground">
              سطح اهمیت و فوریت <span className="text-rose-400">*</span>
            </label>
            <select
              id="ticket-priority"
              value={priority}
              onChange={(event) => setPriority(event.target.value as TicketPriority)}
              className="mt-2 w-full rounded-xl border border-border bg-background px-3 py-2.5 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {(Object.keys(TICKET_PRIORITY_LABELS) as TicketPriority[]).map((value) => (
                <option key={value} value={value}>
                  {TICKET_PRIORITY_LABELS[value]}
                </option>
              ))}
            </select>
            <p className="mt-1.5 text-[11px] text-muted-foreground">
              اولویت اعلام‌شده پیشنهادی است و ممکن است توسط کارشناس تغییر کند.
            </p>
          </div>
        </div>

        {/* CC — real same-tenant directory members, persisted as read-only participants. */}
        <div>
          <label htmlFor="ticket-cc" className="text-xs font-semibold text-foreground">
            رونوشت برای همکاران (اختیاری)
          </label>
          {ccSelected.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-2">
              {ccSelected.map((member) => (
                <span
                  key={member.id}
                  className="inline-flex items-center gap-1.5 rounded-full border border-primary/30 bg-primary/10 px-3 py-1 text-xs text-primary"
                >
                  {directoryFullName(member)}
                  <button
                    type="button"
                    onClick={() => setCcSelected((prev) => prev.filter((m) => m.id !== member.id))}
                    aria-label={`حذف ${directoryFullName(member)}`}
                    className="rounded-full p-0.5 hover:bg-primary/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <X className="h-3 w-3" aria-hidden="true" />
                  </button>
                </span>
              ))}
            </div>
          )}
          <div className="relative mt-2">
            <input
              id="ticket-cc"
              type="text"
              value={ccQuery}
              onChange={(event) => setCcQuery(event.target.value)}
              placeholder="نام یا نام کاربری همکاران را جست‌وجو کنید"
              autoComplete="off"
              className="w-full rounded-xl border border-border bg-background px-3 py-2.5 text-sm text-foreground placeholder:text-muted-foreground/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
            {ccLoading && (
              <Loader2
                className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 animate-spin text-muted-foreground"
                aria-hidden="true"
              />
            )}
            {ccOptions.length > 0 && (
              <ul className="absolute z-10 mt-1 max-h-56 w-full overflow-auto rounded-xl border border-border bg-card py-1 shadow-xl">
                {ccOptions.map((member) => (
                  <li key={member.id}>
                    <button
                      type="button"
                      onClick={() => {
                        setCcSelected((prev) => [...prev, member]);
                        setCcQuery('');
                        setCcOptions([]);
                      }}
                      className="flex w-full items-center justify-between px-3 py-2 text-sm text-foreground hover:bg-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <span>{directoryFullName(member)}</span>
                      {member.jobTitle && (
                        <span className="text-[11px] text-muted-foreground">{member.jobTitle}</span>
                      )}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <p className="mt-1.5 text-[11px] text-muted-foreground">
            افراد انتخاب‌شده از ثبت درخواست و تغییرات قابل مشاهده آن مطلع می‌شوند.
          </p>
        </div>

        <div>
          <div className="flex items-center justify-between">
            <label htmlFor="ticket-subject" className="text-xs font-semibold text-foreground">
              موضوع تیکت <span className="text-rose-400">*</span>
            </label>
            <span className="text-[11px] tabular-nums text-muted-foreground">
              {subject.length.toLocaleString('fa-IR')} از{' '}
              {MAX_TICKET_SUBJECT.toLocaleString('fa-IR')}
            </span>
          </div>
          <input
            id="ticket-subject"
            type="text"
            required
            maxLength={MAX_TICKET_SUBJECT}
            value={subject}
            onChange={(event) => setSubject(event.target.value)}
            placeholder="موضوع درخواست یا مشکل خود را به‌صورت کوتاه و روشن بنویسید."
            className="mt-2 w-full rounded-xl border border-border bg-background px-3 py-2.5 text-sm text-foreground placeholder:text-muted-foreground/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
        </div>

        <div>
          <div className="flex items-center justify-between">
            <label htmlFor="ticket-body" className="text-xs font-semibold text-foreground">
              شرح و توضیحات درخواست <span className="text-rose-400">*</span>
            </label>
            <span className="text-[11px] tabular-nums text-muted-foreground">
              {body.length.toLocaleString('fa-IR')} از {MAX_TICKET_BODY.toLocaleString('fa-IR')}
            </span>
          </div>
          <textarea
            id="ticket-body"
            required
            rows={7}
            maxLength={MAX_TICKET_BODY}
            value={body}
            onChange={(event) => setBody(event.target.value)}
            placeholder="لطفاً مشکل، مراحل ایجاد آن، پیام خطای مشاهده‌شده و نتیجه مورد انتظار را توضیح دهید."
            className="mt-2 w-full rounded-xl border border-border bg-background px-3 py-2.5 text-sm leading-7 text-foreground placeholder:text-muted-foreground/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
        </div>

        {/* Attachments — drag & drop over the REAL upload route (10 MB, allowlist). */}
        <div>
          <div className="text-xs font-semibold text-foreground">پیوست فایل‌ها و مستندات</div>
          <div
            role="button"
            tabIndex={0}
            onClick={() => fileInputRef.current?.click()}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') fileInputRef.current?.click();
            }}
            onDragOver={(e) => {
              e.preventDefault();
              setDragActive(true);
            }}
            onDragLeave={() => setDragActive(false)}
            onDrop={onDrop}
            data-testid="ticket-dropzone"
            className={cn(
              'mt-2 grid cursor-pointer place-items-center rounded-2xl border-2 border-dashed px-4 py-8 text-center transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
              dragActive
                ? 'border-primary bg-primary/10'
                : 'border-border bg-secondary/20 hover:border-primary/40'
            )}
          >
            <span className="grid h-11 w-11 place-items-center rounded-full bg-primary/15 text-primary">
              <UploadCloud className="h-5 w-5" aria-hidden="true" />
            </span>
            <span className="mt-3 text-sm font-medium text-foreground">
              برای بار‌گذاری، فایل‌ها را اینجا بکشید یا{' '}
              <span className="text-primary underline underline-offset-4">
                از حافظه انتخاب کنید
              </span>
            </span>
            <span className="mt-1.5 text-[11px] text-muted-foreground">
              تصاویر، PDF، ZIP، فایل‌های متنی و مستندات مجاز — حداکثر ۱۰ مگابایت برای هر فایل
            </span>
          </div>
          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept={TICKET_ATTACHMENT_ACCEPT}
            hidden
            onChange={(e) => {
              addFiles(e.target.files);
              e.target.value = '';
            }}
          />

          {files.length > 0 && (
            <ul className="mt-3 space-y-2" data-testid="ticket-files">
              {files.map((item) => (
                <li
                  key={item.key}
                  className={cn(
                    'flex items-center gap-3 rounded-xl border px-3 py-2.5',
                    item.error
                      ? 'border-rose-500/40 bg-rose-500/5'
                      : 'border-border bg-secondary/20'
                  )}
                >
                  <Paperclip
                    className="h-4 w-4 shrink-0 text-muted-foreground"
                    aria-hidden="true"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm text-foreground" dir="ltr">
                      {item.file.name}
                    </div>
                    <div className="text-[11px] text-muted-foreground">
                      {item.error ?? formatAttachmentSize(item.file.size)}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => removeFile(item.key)}
                    aria-label={`حذف ${item.file.name}`}
                    className="rounded-full p-1.5 text-muted-foreground hover:bg-rose-500/10 hover:text-rose-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <X className="h-4 w-4" aria-hidden="true" />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

        {/* Partial upload failure — the ticket exists; only these files failed. */}
        {uploadState === 'partial' && (
          <div
            role="alert"
            className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-4 text-sm"
            data-testid="ticket-partial"
          >
            <p className="font-semibold text-amber-500">
              تیکت ثبت شد، اما بار‌گذاری برخی فایل‌ها ناموفق بود.
            </p>
            <ul className="mt-2 list-inside list-disc space-y-0.5 text-muted-foreground">
              {failedFiles.map((f) => (
                <li key={f.key} dir="ltr" className="text-left">
                  {f.file.name}
                </li>
              ))}
            </ul>
            <div className="mt-3 flex flex-wrap gap-2">
              <button
                type="button"
                onClick={retryFailed}
                className="rounded-lg bg-amber-500/20 px-3 py-1.5 text-xs font-semibold text-amber-500 hover:bg-amber-500/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                تلاش مجدد برای فایل‌های ناموفق
              </button>
              <Link
                href={`/home/support/${createdTicketId}`}
                className="rounded-lg border border-border px-3 py-1.5 text-xs text-foreground hover:bg-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                مشاهده تیکت ثبت‌شده
              </Link>
            </div>
          </div>
        )}

        <div className="flex items-center justify-between gap-3 border-t border-border pt-5">
          <p className="hidden text-[11px] text-muted-foreground sm:block">
            اطلاعات ورودی به‌صورت رمزنگاری‌شده و محرمانه ثبت می‌گردد.
          </p>
          <button
            type="submit"
            disabled={!canSubmit || uploadState === 'partial'}
            data-testid="ticket-submit"
            className="inline-flex items-center gap-2 rounded-xl bg-gradient-to-l from-blue-600 to-blue-500 px-6 py-2.5 text-sm font-semibold text-white shadow-lg shadow-blue-600/20 transition hover:from-blue-500 hover:to-blue-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50"
          >
            <Send className="h-4 w-4 -scale-x-100" aria-hidden="true" />
            {uploadState === 'creating'
              ? 'در حال ثبت تیکت...'
              : uploadState === 'uploading'
                ? 'در حال بار‌گذاری فایل‌ها...'
                : 'ثبت و ارسال تیکت'}
          </button>
        </div>
      </form>
    </div>
  );
}
