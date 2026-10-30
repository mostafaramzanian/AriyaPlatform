'use client';

import * as React from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useCorePermissions } from '@/components/core/useCorePermissions';
import { CoreError, CoreForbidden, CoreLoading } from '@/components/core/CoreStates';
import { HrLeaveView } from './HrLeaveView';
import { HrLeaveApprovalView } from './HrLeaveApprovalView';
import { HrLeaveTeamView } from './HrLeaveTeamView';
import { HrMissionView } from './HrMissionView';
import { HrMissionApprovalView } from './HrMissionApprovalView';
import { HrMissionTeamView } from './HrMissionTeamView';
import { HrSelfRequestsView } from './HrMyAttendanceView';
import { cn } from '@/lib/utils';

type Tab = 'mine' | 'team' | 'organization' | 'approvals';
type Domain = 'leave' | 'mission';
const TABS: Tab[] = ['mine', 'team', 'organization', 'approvals'];
const SUFFIX: Record<Tab, string> = {
  mine: 'read.self', team: 'read.team', organization: 'read', approvals: 'approve',
};

function Workspace({ domain }: { domain: Domain }) {
  const { permissions, isLoading, error, reload } = useCorePermissions(true);
  const router = useRouter();
  const pathname = usePathname();
  const search = useSearchParams();
  const allowed = TABS.filter((tab) => permissions.includes(`hr.${domain}.${SUFFIX[tab]}`));
  const fallback = allowed[0];
  const requested = search.get('tab');
  // Resolve authorization BEFORE mounting a panel. A stale/forbidden URL can never
  // briefly mount its component (and thus never starts an unauthorized request).
  const active = allowed.find((tab) => tab === requested) ?? fallback;
  const query = search.toString();
  React.useEffect(() => {
    if (isLoading || !active || requested === active) return;
    const params = new URLSearchParams(query);
    params.set('tab', active);
    router.replace(`${pathname}?${params}`, { scroll: false });
  }, [isLoading, active, requested, query, router, pathname]);

  if (isLoading) return <CoreLoading />;
  if (error) return <CoreError message={error} onRetry={reload} />;
  if (!active) return <CoreForbidden message="دسترسی به این فضای کاری برای حساب شما فعال نیست." />;

  const labels: Record<Tab, string> = {
    mine: domain === 'leave' ? 'مرخصی‌های من' : 'ماموریت‌های من',
    team: domain === 'leave' ? 'مرخصی زیرمجموعه' : 'ماموریت زیرمجموعه',
    organization: 'کل سازمان', approvals: 'در انتظار تأیید',
  };
  const select = (tab: Tab) => {
    const params = new URLSearchParams(query);
    params.set('tab', tab);
    router.push(`${pathname}?${params}`, { scroll: false });
  };
  const panels = domain === 'leave'
    ? { team: HrLeaveTeamView, organization: HrLeaveView, approvals: HrLeaveApprovalView }
    : { team: HrMissionTeamView, organization: HrMissionView, approvals: HrMissionApprovalView };
  const Panel = active === 'mine' ? null : panels[active];
  return (
    <div dir="rtl" className="space-y-4 p-4 sm:p-6">
      <h1 className="text-xl font-semibold">{domain === 'leave' ? 'مرخصی‌ها' : 'ماموریت‌ها'}</h1>
      <div role="tablist" aria-label={domain === 'leave' ? 'مرخصی‌ها' : 'ماموریت‌ها'} aria-orientation="horizontal" className="flex gap-1 overflow-x-auto border-b border-border">
        {allowed.map((tab, index) => (
          <button key={tab} type="button" role="tab" id={`${domain}-tab-${tab}`}
            aria-controls={`${domain}-panel`} aria-selected={active === tab}
            tabIndex={active === tab ? 0 : -1}
            className={cn('whitespace-nowrap border-b-2 px-4 py-3 text-sm', active === tab ? 'border-primary text-primary' : 'border-transparent text-muted-foreground')}
            onClick={() => select(tab)}
            onKeyDown={(event) => {
              const offset = event.key === 'ArrowLeft' ? 1 : event.key === 'ArrowRight' ? -1 : 0;
              const target = event.key === 'Home' ? allowed[0] : event.key === 'End' ? allowed.at(-1) : offset ? allowed[(index + offset + allowed.length) % allowed.length] : undefined;
              if (!target) return;
              event.preventDefault();
              document.getElementById(`${domain}-tab-${target}`)?.focus();
              select(target);
            }}>
            {labels[tab]}
          </button>
        ))}
      </div>
      <div key={active} role="tabpanel" id={`${domain}-panel`} aria-labelledby={`${domain}-tab-${active}`} tabIndex={0}>
        {Panel ? <Panel /> : <HrSelfRequestsView domain={domain} />}
      </div>
    </div>
  );
}

export function HrLeaveWorkspaceView() {
  return <React.Suspense fallback={<CoreLoading />}><Workspace domain="leave" /></React.Suspense>;
}

export function HrMissionWorkspaceView() {
  return <React.Suspense fallback={<CoreLoading />}><Workspace domain="mission" /></React.Suspense>;
}
