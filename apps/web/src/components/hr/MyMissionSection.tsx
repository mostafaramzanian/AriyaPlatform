import * as React from 'react';
import { Clock3, Plane } from 'lucide-react';
import { JalaliDateInput } from '@/components/ui/jalali-date-input';
import { CoreEmpty, CoreError, CoreLoading } from '@/components/core/CoreStates';
import { toPersianDigits } from '@/lib/calendar-api';
import {
  fetchMissionOptionGroups,
  submitMyHrMissionRequest,
  type HrMissionOptionGroup,
  type HrMissionRequest,
} from '@/lib/hr-mission-api';
import {
  missionDurationLabel,
  missionRangeLabel,
  missionRequestStatusLabel,
  missionRequestStatusTone,
  missionTimeRangeLabel,
} from '@/lib/hr-mission-labels';
import { HrBadge, HrCard } from './hr-ui';

function maskTime(value: string): string {
  const digits = value.replace(/\D/g, '').slice(0, 4);
  return digits.length > 2 ? `${digits.slice(0, 2)}:${digits.slice(2)}` : digits;
}

export function MyMissionSection(props: {
  items: HrMissionRequest[];
  loading: boolean;
  error: string | null;
}) {
  const { items: missionItems, loading: missionLoading, error: missionError } = props;

  const [formOpen, setFormOpen] = React.useState(false);
  const [groups, setGroups] = React.useState<HrMissionOptionGroup[]>([]);
  const [groupsLoading, setGroupsLoading] = React.useState(false);
  const [picks, setPicks] = React.useState<Record<string, string>>({});
  const [mFrom, setMFrom] = React.useState('');
  const [mTo, setMTo] = React.useState('');
  const [mStart, setMStart] = React.useState('');
  const [mEnd, setMEnd] = React.useState('');
  const [mDest, setMDest] = React.useState('');
  const [mDesc, setMDesc] = React.useState('');
  const [mBusy, setMBusy] = React.useState(false);
  const [mError, setMError] = React.useState<string | null>(null);
  const [mSuccess, setMSuccess] = React.useState(false);
  const [created, setCreated] = React.useState<HrMissionRequest[]>([]);
  /**
   * THE ROWS THE TABLE RENDERS: the local echo, minus every request the newest server read already
   * carries.
   *
   * `created` exists for ONE reason — the row a submit has just returned must appear in the table
   * immediately, before the parent's next read of «مأموریت‌های من» — and it is a PLACEHOLDER, not a
   * second source of truth. Concatenating it with `missionItems` therefore drew a request TWICE the
   * moment the parent re-read that list (which it does on the realtime `request.created` frame and on
   * every manual refresh): once from the echo, once from the server.
   *
   * Filtering the echo by `id` — the STABLE identity both copies share — keeps exactly one row per
   * request AND leaves the SERVER's copy on screen, which is the one carrying the authoritative
   * status and the manager's recorded reason. A request the read does not carry (a filter that
   * excludes it, a page that has not caught up, an echo from a previous session) still shows its
   * echo, because the filter only drops the echo of a row that is already there.
   */
  const items = React.useMemo(() => {
    const alreadyRead = new Set(missionItems.map((request) => request.id));
    return [...created.filter((request) => !alreadyRead.has(request.id)), ...missionItems];
  }, [created, missionItems]);

  const durationGroup = groups.find((g) =>
    g.options?.some((o) => o.code === 'HOURLY' || o.code === 'DAILY')
  );
  const pickedDurationCode = durationGroup?.options?.find(
    (o) => o.id === picks[durationGroup.id]
  )?.code;
  const isHourly = pickedDurationCode === 'HOURLY';

  const openForm = () => {
    setFormOpen((v) => !v);
    setMError(null);
    setMSuccess(false);
    if (groups.length === 0 && !groupsLoading) {
      setGroupsLoading(true);
      fetchMissionOptionGroups({ active: true, pageSize: 50 })
        .then((result) => setGroups(result.items.filter((g) => g.required)))
        .catch(() => setMError('بار‌گذاری انواع ماموریت با خطا مواجه شد.'))
        .finally(() => setGroupsLoading(false));
    }
  };

  const submitMission = async (event: React.FormEvent) => {
    event.preventDefault();
    if (groups.some((g) => !picks[g.id]) || !mFrom || (!isHourly && !mTo)) return;
    if (isHourly && (!mStart || !mEnd || mStart >= mEnd)) {
      setMError('ساعت پایان باید بعد از ساعت شروع باشد.');
      return;
    }
    setMBusy(true);
    setMError(null);
    try {
      const created = await submitMyHrMissionRequest({
        startDate: mFrom,
        endDate: isHourly ? mFrom : mTo,
        destination: mDest.trim() || undefined,
        description: mDesc.trim() || undefined,
        ...(isHourly ? { startTime: mStart, endTime: mEnd } : {}),
        selections: groups
          .filter((g) => picks[g.id])
          .map((g) => ({ optionGroupId: g.id, missionOptionId: picks[g.id] })),
      });
      setCreated((prev) => [created, ...prev]);
      setFormOpen(false);
      setPicks({});
      setMFrom('');
      setMTo('');
      setMStart('');
      setMEnd('');
      setMDest('');
      setMDesc('');
      setMSuccess(true);
    } catch (err: unknown) {
      setMError(err instanceof Error ? err.message : 'ثبت ماموریت با خطا مواجه شد.');
    } finally {
      setMBusy(false);
    }
  };

  const counts = React.useMemo(() => {
    const map = new Map<string, number>();
    for (const item of items) map.set(item.status, (map.get(item.status) ?? 0) + 1);
    return map;
  }, [items]);
  const inProgress = (counts.get('SUBMITTED') ?? 0) + (counts.get('IN_APPROVAL') ?? 0);

  return (
    <div className="space-y-4" data-testid="hr-my-missions-section">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-base font-semibold text-foreground">ماموریت‌ها</h3>
          <p className="mt-0.5 text-[11px] text-muted-foreground">
            سوابق ماموریت‌های سازمانی خودتان — همهٔ اعداد از دفتر واقعی.
          </p>
        </div>
        <button
          type="button"
          onClick={openForm}
          className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-primary px-4 text-xs font-semibold text-primary-foreground transition hover:opacity-90"
          data-testid="hr-my-mission-new-toggle"
        >
          <Plane className="h-4 w-4" aria-hidden="true" />
          {formOpen ? 'بستن فرم' : 'ثبت درخواست ماموریت جدید'}
        </button>
      </div>

      {mSuccess ? (
        <p
          className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-600 dark:text-emerald-300"
          data-testid="hr-my-mission-success"
        >
          درخواست ماموریت شما ثبت شد و برای تأیید مدیر مستقیمتان ارسال شد.
        </p>
      ) : null}

      {formOpen ? (
        <form
          onSubmit={submitMission}
          className="core-card grid gap-3 p-4 sm:grid-cols-2"
          data-testid="hr-my-mission-form"
          aria-label="ثبت درخواست ماموریت"
        >
          {groupsLoading ? (
            <CoreLoading label="در حال بار‌گذاری گزینه‌ها..." />
          ) : (
            groups.map((group) => (
              <div key={group.id} className="flex flex-col gap-1">
                <label
                  className="text-xs text-muted-foreground"
                  htmlFor={`mission-opt-${group.id}`}
                >
                  {group.label} <span className="text-destructive">*</span>
                </label>
                <select
                  id={`mission-opt-${group.id}`}
                  value={picks[group.id] ?? ''}
                  onChange={(e) => setPicks((prev) => ({ ...prev, [group.id]: e.target.value }))}
                  required
                  className="h-10 rounded-xl border border-border bg-background px-3 text-sm text-foreground"
                  data-testid={`hr-my-mission-opt-${group.code}`}
                >
                  <option value="">انتخاب {group.label}</option>
                  {group.options
                    ?.filter((o) => o.active)
                    .map((o) => (
                      <option key={o.id} value={o.id}>
                        {o.label}
                      </option>
                    ))}
                </select>
              </div>
            ))
          )}
          <div className="flex flex-col gap-1">
            <label className="text-xs text-muted-foreground" htmlFor="mission-from">
              از تاریخ (شمسی) <span className="text-destructive">*</span>
            </label>
            <JalaliDateInput
              id="mission-from"
              value={mFrom}
              onChange={(e) => setMFrom(e.target.value)}
              required
              className="h-10 rounded-xl border border-border bg-background px-3 text-sm text-foreground"
              data-testid="hr-my-mission-from"
            />
          </div>
          {!isHourly ? (
            <div className="flex flex-col gap-1">
              <label className="text-xs text-muted-foreground" htmlFor="mission-to">
                تا تاریخ (شمسی) <span className="text-destructive">*</span>
              </label>
              <JalaliDateInput
                id="mission-to"
                value={mTo}
                onChange={(e) => setMTo(e.target.value)}
                required
                className="h-10 rounded-xl border border-border bg-background px-3 text-sm text-foreground"
                data-testid="hr-my-mission-to"
              />
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-3">
              <div className="flex flex-col gap-1">
                <label className="text-xs text-muted-foreground" htmlFor="mission-start">
                  از ساعت <span className="text-destructive">*</span>
                </label>
                <div className="relative">
                  <Clock3
                    className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-primary"
                    aria-hidden="true"
                  />
                  <input
                    id="mission-start"
                    type="text"
                    inputMode="numeric"
                    maxLength={5}
                    dir="ltr"
                    placeholder="08:00"
                    value={mStart}
                    onChange={(e) => setMStart(maskTime(e.target.value))}
                    required
                    className="h-10 w-full rounded-xl border border-border bg-background pr-9 pl-3 text-sm text-foreground tabular-nums"
                    data-testid="hr-my-mission-start"
                  />
                </div>
              </div>
              <div className="flex flex-col gap-1">
                <label className="text-xs text-muted-foreground" htmlFor="mission-end">
                  تا ساعت <span className="text-destructive">*</span>
                </label>
                <div className="relative">
                  <Clock3
                    className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-primary"
                    aria-hidden="true"
                  />
                  <input
                    id="mission-end"
                    type="text"
                    inputMode="numeric"
                    maxLength={5}
                    dir="ltr"
                    placeholder="17:00"
                    value={mEnd}
                    onChange={(e) => setMEnd(maskTime(e.target.value))}
                    required
                    className="h-10 w-full rounded-xl border border-border bg-background pr-9 pl-3 text-sm text-foreground tabular-nums"
                    data-testid="hr-my-mission-end"
                  />
                </div>
              </div>
            </div>
          )}
          <div className="flex flex-col gap-1 sm:col-span-2">
            <label className="text-xs text-muted-foreground" htmlFor="mission-dest">
              مقصد / محل ماموریت
            </label>
            <input
              id="mission-dest"
              type="text"
              value={mDest}
              onChange={(e) => setMDest(e.target.value)}
              placeholder="مثال: اصفهان — کارخانه شماره ۲"
              className="h-10 rounded-xl border border-border bg-background px-3 text-sm text-foreground placeholder:text-muted-foreground"
              data-testid="hr-my-mission-dest"
            />
          </div>
          <div className="flex flex-col gap-1 sm:col-span-2">
            <label className="text-xs text-muted-foreground" htmlFor="mission-desc">
              علت و شرح ماموریت (اختیاری)
            </label>
            <textarea
              id="mission-desc"
              value={mDesc}
              onChange={(e) => setMDesc(e.target.value)}
              rows={2}
              placeholder="مثال: نصب و راه‌اندازی خط تولید..."
              className="rounded-xl border border-border bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground"
              data-testid="hr-my-mission-desc"
            />
          </div>
          <div className="sm:col-span-2 flex items-center gap-2">
            <button
              type="submit"
              disabled={
                mBusy ||
                groups.some((g) => !picks[g.id]) ||
                !mFrom ||
                (!isHourly && !mTo) ||
                (isHourly && (!mStart || !mEnd || mStart >= mEnd))
              }
              className="h-10 rounded-xl bg-primary px-5 text-sm font-medium text-primary-foreground transition hover:opacity-90 disabled:opacity-50"
              data-testid="hr-my-mission-submit"
            >
              {mBusy ? 'در حال ارسال...' : 'ارسال درخواست'}
            </button>
            {mError ? (
              <p className="text-xs text-destructive" data-testid="hr-my-mission-error">
                {mError}
              </p>
            ) : null}
          </div>
        </form>
      ) : null}

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {[
          { label: 'کل ماموریت‌ها', value: items.length, tone: 'text-primary' },
          { label: 'تأیید شده', value: counts.get('APPROVED') ?? 0, tone: 'text-emerald-500' },
          { label: 'در گردش تأیید', value: inProgress, tone: 'text-amber-500' },
          {
            label: 'نیازمند اصلاح',
            value: counts.get('CORRECTION_REQUIRED') ?? 0,
            tone: 'text-destructive',
          },
        ].map((card) => (
          <HrCard key={card.label} className="p-4">
            <p className="text-[11px] text-muted-foreground">{card.label}</p>
            <p className={`mt-2 text-2xl font-extrabold tabular-nums ${card.tone}`}>
              {toPersianDigits(card.value)}
            </p>
          </HrCard>
        ))}
      </div>

      <HrCard>
        <div className="border-b border-border px-4 py-3">
          <h3 className="flex items-center gap-2 text-sm font-semibold text-foreground">
            <Plane className="h-4 w-4" aria-hidden="true" />
            درخواست‌های ثبت‌شده ماموریت من
          </h3>
          <p className="mt-0.5 text-[11px] text-muted-foreground">
            لیست آخرین سوابق و وضعیت گردش‌کار اداری
          </p>
        </div>
        {missionLoading ? (
          <CoreLoading label="در حال دریافت مأموریت‌ها..." />
        ) : missionError ? (
          <CoreError message={missionError} />
        ) : items.length === 0 ? (
          <CoreEmpty message="درخواست ماموریتی برای شما ثبت نشده است." />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[720px] text-sm">
              <thead>
                <tr className="border-b border-border text-[11px] text-muted-foreground">
                  <th className="px-4 py-3 text-start font-medium">بازه زمانی ماموریت</th>
                  <th className="px-4 py-3 text-start font-medium">نوع و مدت</th>
                  <th className="px-4 py-3 text-start font-medium">ساعت حضور</th>
                  <th className="px-4 py-3 text-start font-medium">مقصد / محل ماموریت</th>
                  <th className="px-4 py-3 text-start font-medium">وضعیت درخواست</th>
                  <th className="px-4 py-3 text-start font-medium">بازخورد مدیر</th>
                </tr>
              </thead>
              <tbody>
                {items.map((request) => (
                  <tr
                    key={request.id}
                    className="border-b border-border last:border-0 hover:bg-secondary/30"
                    data-testid={`hr-my-mission-row-${request.id}`}
                  >
                    <td className="px-4 py-3 tabular-nums text-muted-foreground">
                      {missionRangeLabel(request.startDate, request.endDate)}
                    </td>
                    <td className="px-4 py-3">
                      <span className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-background px-2.5 py-1 text-[11px] text-foreground">
                        {missionDurationLabel(request.durationMode)}
                      </span>
                    </td>
                    <td className="px-4 py-3 tabular-nums text-muted-foreground">
                      {missionTimeRangeLabel(request.startTime, request.endTime) || '—'}
                    </td>
                    <td className="px-4 py-3 text-xs text-muted-foreground">
                      {request.destination ?? '—'}
                    </td>
                    <td className="px-4 py-3">
                      <HrBadge tone={missionRequestStatusTone(request.status)}>
                        {missionRequestStatusLabel(request.status)}
                      </HrBadge>
                    </td>
                    <td className="px-4 py-3 text-xs text-muted-foreground">
                      {request.status === 'CORRECTION_REQUIRED'
                        ? (request.correctionReason ?? '—')
                        : request.status === 'REJECTED'
                          ? (request.rejectionReason ?? '—')
                          : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </HrCard>
    </div>
  );
}
