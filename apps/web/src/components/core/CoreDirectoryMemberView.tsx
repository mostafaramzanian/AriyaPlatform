'use client';

import * as React from 'react';
import Link from 'next/link';
import {
  ArrowRight,
  Building2,
  CheckCircle2,
  Copy,
  Mail,
  Network,
  Phone,
  PhoneCall,
  User,
} from 'lucide-react';

import { CoreApiError } from '@/lib/core-http';
import { directoryFullName, fetchDirectoryMember, type DirectoryMember } from '@/lib/directory-api';
import { useReloadToken } from '@/hooks/use-reload-token';
import { CoreError, CoreForbidden, CoreLoading } from './CoreStates';
import { DirectoryAvatar } from './DirectoryAvatar';
import detailStyles from './CoreSurveyDetailView.module.css';

/**
 * Phase 49D-1: Organization Directory member detail.
 *
 * Renders only the approved directory projection from
 * `GET /users/directory/:id`. Cross-tenant and unknown ids are both 404 on the
 * backend, so this view shows one identical not-found state for either — it
 * cannot be used to probe whether a foreign user exists.
 */

const STATUS_LABELS: Record<string, string> = {
  EMPLOYEE: 'کارمند',
  VISITOR: 'بازدیدکننده',
  LEAD: 'سرنخ',
  CUSTOMER: 'مشتری',
  PARTNER: 'همکار',
};

function DetailRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="rounded-xl border border-border/60 bg-secondary/20 px-4 py-3">
      <dt className="text-[11px] text-muted-foreground">{label}</dt>
      <dd className="mt-1.5 text-sm font-medium text-foreground">{children}</dd>
    </div>
  );
}

function PresenceDot({ online }: { online?: boolean }) {
  return (
    <span
      data-testid="member-presence"
      data-state={online ? 'online' : 'offline'}
      title={online ? 'آنلاین' : 'آفلاین'}
      className={`absolute bottom-1.5 end-1.5 block h-4 w-4 rounded-full ring-[3px] ring-card ${
        online ? 'bg-emerald-500' : 'bg-muted-foreground/40'
      }`}
      aria-label={online ? 'آنلاین' : 'آفلاین'}
    />
  );
}

export function CoreDirectoryMemberView({ memberId }: { memberId: string }) {
  const [member, setMember] = React.useState<DirectoryMember | null>(null);
  const [isLoading, setIsLoading] = React.useState(true);
  const [error, setError] = React.useState<{ message: string; status: number | null } | null>(null);
  // Loading/error arming lives in the retry handler (same commit as the token
  // bump) and in the memberId-change reset below — never in the effect body
  // (`react-hooks/set-state-in-effect`): the effect only settles. First mount
  // is covered by the initial `isLoading: true`.
  const { token: reloadToken, reload } = useReloadToken(setIsLoading, setError);
  const [prevMemberId, setPrevMemberId] = React.useState(memberId);
  if (prevMemberId !== memberId) {
    setPrevMemberId(memberId);
    setIsLoading(true);
    setError(null);
  }

  React.useEffect(() => {
    let cancelled = false;

    fetchDirectoryMember(memberId)
      .then((data) => {
        if (cancelled) return;
        setMember(data);
        setIsLoading(false);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setMember(null);
        setError({
          message: err instanceof Error ? err.message : 'دریافت اطلاعات همکار با خطا مواجه شد.',
          status: err instanceof CoreApiError ? err.status : null,
        });
        setIsLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [memberId, reloadToken]);

  const backLink = (
    <div className={detailStyles.crumbs}>
      <span>سامانهٔ دفترچهٔ سازمانی / پروفایل و شناسنامهٔ شغلی همکار</span>
      <Link href="/home/directory" className={detailStyles.backLink}>
        <ArrowRight size={15} aria-hidden="true" />
        بازگشت به دفترچه سازمانی
      </Link>
    </div>
  );

  if (isLoading) {
    return (
      <div className="space-y-6">
        {backLink}
        <div className="core-card p-core-card">
          <CoreLoading label="در حال بار‌گذاری اطلاعات همکار..." lines={5} />
        </div>
      </div>
    );
  }

  if (error?.status === 403) {
    return (
      <div className="space-y-6">
        {backLink}
        <CoreForbidden message="شما به دفترچه سازمانی دسترسی ندارید." />
      </div>
    );
  }

  if (error?.status === 404) {
    return (
      <div className="space-y-6">
        {backLink}
        <div
          className="rounded-2xl border border-dashed border-border bg-muted/40 px-6 py-10 text-center"
          data-testid="directory-not-found"
        >
          <h1 className="text-base font-semibold text-foreground">همکار یافت نشد</h1>
          <p className="mt-2 text-sm text-muted-foreground">
            این همکار در دفترچه سازمانی شما وجود ندارد.
          </p>
        </div>
      </div>
    );
  }

  if (error || !member) {
    return (
      <div className="space-y-6">
        {backLink}
        <CoreError
          message={error?.message ?? 'اطلاعات همکار یافت نشد.'}
          onRetry={error?.status === 401 ? undefined : reload}
        />
      </div>
    );
  }

  return (
    <div className={detailStyles.register} dir="rtl" data-testid="directory-member-register">
      {backLink}
      <DirectoryMemberCard member={member} />
    </div>
  );
}

function DirectoryMemberCard({ member }: { member: DirectoryMember }) {
  const name = directoryFullName(member) ?? member.email;
  const managerName = member.manager ? directoryFullName(member.manager) : null;
  const [copied, setCopied] = React.useState(false);

  const copyEmail = async () => {
    try {
      await navigator.clipboard.writeText(member.email);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard unavailable — the email itself is still visible below.
    }
  };

  return (
    <div className="grid gap-5" data-testid="directory-member-profile">
      {/* Hero card — badges, presence avatar, identity, real contact actions. */}
      <header className={detailStyles.hero}>
        <div className={detailStyles.heroTop}>
          <div className={detailStyles.badgeGroup}>
            <span className={detailStyles.badge} data-state={member.online ? 'PUBLISHED' : 'DRAFT'}>
              {member.online ? 'شاغل و فعال' : 'غیرفعال در شبکه'}
            </span>
            <span className={detailStyles.badge} data-tone="id" dir="ltr">
              ID: {member.id.slice(0, 8)}
            </span>
            {member.status && (
              <span className={detailStyles.badge} data-tone="anonymous">
                {STATUS_LABELS[member.status] ?? member.status}
              </span>
            )}
          </div>
          <div className={detailStyles.heroActions}>
            <a href={`mailto:${member.email}`}>
              <Mail size={15} aria-hidden="true" />
              ارسال ایمیل
            </a>
            {member.phone && (
              <a href={`tel:${member.phone}`}>
                <Phone size={15} aria-hidden="true" />
                تماس
              </a>
            )}
            <button type="button" onClick={copyEmail}>
              <Copy size={15} aria-hidden="true" />
              {copied ? 'کپی شد' : 'کپی ایمیل'}
            </button>
          </div>
        </div>

        <div className="flex flex-col items-start gap-5 sm:flex-row sm:items-center">
          <span className="relative shrink-0">
            <DirectoryAvatar member={member} size="lg" />
            <PresenceDot online={member.online} />
          </span>
          <div className="min-w-0">
            <h1 id="directory-member-heading" className="text-2xl font-bold text-foreground">
              {name}
            </h1>
            <p className="mt-1 text-sm text-muted-foreground">
              {member.jobTitle ?? '—'}
              {member.department ? ` · دپارتمان ${member.department}` : ''}
            </p>
            <a
              href={`mailto:${member.email}`}
              className="mt-1 inline-flex items-center gap-1.5 text-xs text-primary hover:underline"
              dir="ltr"
            >
              <Mail size={13} aria-hidden="true" />
              {member.email}
            </a>
          </div>
        </div>
      </header>

      {/* Reference two-column body — contact info vs organizational position. */}
      <div className="grid gap-5 lg:grid-cols-2">
        <section className={detailStyles.formCard} aria-labelledby="directory-member-contact">
          <h2
            id="directory-member-contact"
            className="flex items-center gap-2 text-sm font-bold text-foreground"
          >
            <PhoneCall size={16} aria-hidden="true" className="text-primary" />
            راه‌های ارتباطی و نشانی سازمانی
          </h2>
          <p className="text-[11px] text-muted-foreground">اطلاعات تماس مستقیم و دسترسی در شرکت</p>
          <dl className="grid gap-3">
            <DetailRow label="ایمیل سازمانی">
              <a
                href={`mailto:${member.email}`}
                className="inline-flex items-center gap-1.5 text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                dir="ltr"
              >
                {member.email}
              </a>
            </DetailRow>
            <DetailRow label="تلفن مستقیم سازمانی">
              {member.phone ? (
                <a
                  href={`tel:${member.phone}`}
                  className="inline-flex items-center gap-1.5 text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  dir="ltr"
                >
                  {member.phone}
                </a>
              ) : (
                '—'
              )}
            </DetailRow>
            <DetailRow label="شمارهٔ داخلی">
              {member.extension ? (
                <span className="inline-flex items-center gap-2">
                  <span
                    className="rounded-md border border-success/30 bg-success/10 px-2 py-0.5 text-[10px]"
                    style={{ color: 'oklch(var(--success))' }}
                  >
                    خط فعال
                  </span>
                  {member.extension}
                </span>
              ) : (
                '—'
              )}
            </DetailRow>
          </dl>
        </section>

        <section className={detailStyles.formCard} aria-labelledby="directory-member-org">
          <h2
            id="directory-member-org"
            className="flex items-center gap-2 text-sm font-bold text-foreground"
          >
            <Network size={16} aria-hidden="true" className="text-primary" />
            جایگاه سازمانی و ساختار اداری
          </h2>
          <p className="text-[11px] text-muted-foreground">سلسله‌مراتب مدیریتی و انتسابات شغلی</p>
          <dl className="grid gap-3">
            <DetailRow label="واحد سازمانی">
              <span className="inline-flex items-center gap-2">
                <Building2 size={14} aria-hidden="true" className="text-muted-foreground" />
                {member.department || '—'}
              </span>
            </DetailRow>
            <DetailRow label="سمت سازمانی">
              <span className="inline-flex items-center gap-2">
                <User size={14} aria-hidden="true" className="text-muted-foreground" />
                {member.jobTitle || '—'}
              </span>
            </DetailRow>
            <DetailRow label="مدیر مستقیم / سرپرست واحد">
              {member.manager ? (
                <Link
                  href={`/home/directory/${member.manager.id}`}
                  className="inline-flex items-center gap-2 text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <DirectoryAvatar member={member.manager} size="sm" />
                  <span>
                    {managerName ?? 'مدیر'}
                    {member.manager.jobTitle ? ` (${member.manager.jobTitle})` : ''}
                  </span>
                </Link>
              ) : (
                '—'
              )}
            </DetailRow>
            <DetailRow label="وضعیت استخدامی">
              <span className="inline-flex items-center gap-2">
                <CheckCircle2
                  size={14}
                  aria-hidden="true"
                  className={member.online ? 'text-emerald-500' : 'text-muted-foreground'}
                />
                {STATUS_LABELS[member.status ?? ''] ?? member.status ?? '—'}
                {member.online && (
                  <span
                    className="rounded-md border border-success/30 bg-success/10 px-2 py-0.5 text-[10px]"
                    style={{ color: 'oklch(var(--success))' }}
                  >
                    فعال در سامانه
                  </span>
                )}
              </span>
            </DetailRow>
          </dl>
        </section>
      </div>
    </div>
  );
}
