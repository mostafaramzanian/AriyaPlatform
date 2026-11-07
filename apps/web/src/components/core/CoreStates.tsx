/**
 * Phase 49B: minimal, reusable Core UI states.
 *
 * Loading uses role="status" + aria-live="polite"; error uses the existing
 * Alert primitive; empty renders a message only — never placeholder rows.
 */

import { ARIA_BRAND } from '@/components/brand/aria-mark';
import Link from 'next/link';
import { ArrowLeft, Plus, ShieldOff } from 'lucide-react';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

export function CoreLoading({
  label = 'در حال بار‌گذاری...',
  className = '',
  lines = 3,
}: {
  label?: string;
  className?: string;
  lines?: number;
}) {
  return (
    <div role="status" aria-live="polite" aria-busy="true" className={`space-y-3 ${className}`}>
      <span className="sr-only">{label}</span>
      {Array.from({ length: lines }).map((_, index) => (
        <div
          key={index}
          aria-hidden="true"
          className="h-4 w-full animate-pulse rounded-lg bg-muted"
          style={{ maxWidth: `${100 - index * 12}%` }}
        />
      ))}
    </div>
  );
}

export function CoreError({
  message,
  onRetry,
  retryLabel = 'تلاش دوباره',
  className = '',
}: {
  message: string;
  onRetry?: () => void;
  retryLabel?: string;
  className?: string;
}) {
  return (
    <div className={`space-y-4 ${className}`}>
      <Alert type="error" message={message} />
      {onRetry && (
        <Button type="button" onClick={onRetry} className="text-sm">
          {retryLabel}
        </Button>
      )}
    </div>
  );
}

/**
 * ui-redesign: the forbidden state is a full, self-contained card — the ONLY
 * thing on screen for a section the caller cannot read. Callers that used to
 * paint partial chrome around a 403 now early-return this, per the platform
 * rule "no access → no partial UI".
 *
 * Both actions map to real surfaces: «بازگشت به خانه» → /, and
 * «درخواست مجوز دسترسی» → /home/support/new (the product's actual ticket flow;
 * there is no dedicated access-request endpoint, and none was invented).
 */
export function CoreForbidden({
  message = 'شما به این بخش دسترسی ندارید.',
  className = '',
}: {
  message?: string;
  className?: string;
}) {
  return (
    <div className={cn('flex justify-center px-4 py-10', className)}>
      <section
        role="alert"
        data-testid="core-forbidden"
        className="core-card w-full max-w-lg overflow-hidden px-6 py-10 text-center sm:px-10"
      >
        <div
          aria-hidden="true"
          className="relative mx-auto grid h-16 w-16 place-items-center rounded-2xl border border-warning/30 bg-warning/10 shadow-[0_0_42px_-8px_oklch(var(--warning)/0.45)]"
        >
          <ShieldOff className="h-8 w-8 text-warning" />
        </div>

        <div className="mt-5 inline-flex items-center gap-2 rounded-full border border-border bg-muted/50 px-3 py-1 text-[11px] font-medium">
          <span dir="ltr" className="font-mono tracking-wide text-warning">
            HTTP 403 Forbidden
          </span>
          <span aria-hidden="true" className="h-1 w-1 rounded-full bg-warning" />
          <span className="text-muted-foreground">سیاست امنیت داده</span>
        </div>

        <h2 className="mt-4 text-xl font-bold text-foreground">
          دسترسی به این بخش محدود است
        </h2>
        <p className="mt-3 text-sm leading-7 text-muted-foreground">
          نقش کاربری فعلی شما مجوز لازم برای مشاهده یا ویرایش این منبع سازمانی را
          ندارد.
        </p>

        <div className="mt-5 rounded-xl border border-border bg-muted/40 px-4 py-3 text-xs leading-6 text-muted-foreground">
          {message}
        </div>

        <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
          <Link
            href="/home/support/new"
            className="inline-flex items-center gap-2 rounded-lg bg-primary px-4 py-2.5 text-sm font-semibold text-primary-foreground transition hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            درخواست مجوز دسترسی
          </Link>
          <Link
            href="/"
            className="inline-flex items-center gap-2 rounded-lg border border-border bg-surface px-4 py-2.5 text-sm font-medium text-foreground transition hover:border-primary/40 hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
          >
            بازگشت به خانه
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          </Link>
        </div>

        <div className="mt-8 flex items-center justify-between border-t border-border pt-4 text-[11px] text-muted-foreground">
          <span>{ARIA_BRAND.descriptorFa} {ARIA_BRAND.nameFa}</span>
          <span dir="ltr" className="font-mono">
            SEC-ERR-403
          </span>
        </div>
      </section>
    </div>
  );
}

export function CoreEmpty({
  message,
  className = '',
}: {
  message: string;
  className?: string;
}) {
  return (
    <div
      className={`rounded-2xl border border-dashed border-border bg-muted/40 px-6 py-10 text-center text-sm text-muted-foreground ${className}`}
    >
      {message}
    </div>
  );
}
