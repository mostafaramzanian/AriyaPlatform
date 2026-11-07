'use client';

import * as React from 'react';
import Link from 'next/link';
import {
  Archive,
  Bell,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  ClipboardList,
  Eye,
  FileText,
  ListChecks,
  Pencil,
  Plus,
  RotateCcw,
  Search,
  User,
} from 'lucide-react';

import { CoreApiError } from '@/lib/core-http';
import { useReloadToken } from '@/hooks/use-reload-token';
import { useRealtimeVersion } from '@/components/providers/RealtimeProvider';
import {
  SURVEY_PAGE_SIZE,
  fetchSurveySummary,
  formatSurveyTime,
  listSurveys,
  surveyStatusLabel,
  surveyUserName,
  type Survey,
  type SurveyQuery,
  type SurveyStatus,
  type SurveySummary,
} from '@/lib/surveys-api';
import { useCorePermissions } from './useCorePermissions';
import { CoreSelect } from './CoreSelect';
import { CoreEmpty, CoreError, CoreForbidden, CoreLoading } from './CoreStates';
import styles from './CoreSurveysView.module.css';

/**
 * Survey register — redesigned after the reference layout.
 *
 * Everything visible is API-backed:
 *  - the four metric cards come from `GET /surveys/summary`, computed over the
 *    caller's own visible set (a participant's totals can never leak drafts);
 *  - the toolbar's search / scope / status / answered filters are sent to
 *    `GET /surveys` verbatim — the server decides visibility, the client never
 *    pre-filters;
 *  - each card's response count appears only when the backend projects it
 *    (`admin.surveys.results`), and the participation bar divides it by the
 *    summary's `audienceSize` = current tenant users, labeled honestly.
 *
 * Realtime: `survey.changed` bumps the `surveys` channel and re-reads BOTH the
 * list page and the summary — no router.refresh, no reload of the page.
 *
 * Nothing is invented: no export button (no contract), no per-row identifier
 * beyond the survey's own id prefix, no department names the API does not send.
 */

const MANAGE_PERMISSION = 'admin.surveys.manage';
const RESULTS_PERMISSION = 'admin.surveys.results';

const SCOPE_OPTIONS: Array<{ value: NonNullable<SurveyQuery['scope']>; label: string }> = [
  { value: 'available', label: 'قابل پاسخ' },
  { value: 'mine', label: 'ساخته‌شده توسط من' },
  { value: 'all', label: 'همه' },
];

const STATUS_OPTIONS: Array<{ value: SurveyStatus | ''; label: string }> = [
  { value: '', label: 'همهٔ وضعیت‌ها' },
  { value: 'DRAFT', label: surveyStatusLabel('DRAFT') },
  { value: 'PUBLISHED', label: surveyStatusLabel('PUBLISHED') },
  { value: 'CLOSED', label: surveyStatusLabel('CLOSED') },
];

const RESPONSE_OPTIONS = [
  { value: '', label: 'همه' },
  { value: 'answered', label: 'پاسخ داده‌ام' },
  { value: 'unanswered', label: 'پاسخ نداده‌ام' },
];

const fa = (value: number) => value.toLocaleString('fa-IR');

function participationRate(survey: Survey, audienceSize: number | undefined): number | null {
  if (survey.responseCount === null || !audienceSize || audienceSize <= 0) return null;
  return Math.min(100, Math.round((survey.responseCount / audienceSize) * 100));
}

export function SurveyStatusBadge({ status }: { status: SurveyStatus }) {
  return (
    <span data-testid="survey-status" data-state={status} className={styles.badge}>
      {surveyStatusLabel(status)}
    </span>
  );
}

export function CoreSurveysView() {
  const realtimeVersion = useRealtimeVersion('surveys');
  const { permissions } = useCorePermissions(true);
  const [scope, setScope] = React.useState<NonNullable<SurveyQuery['scope']>>('available');
  const [status, setStatus] = React.useState<SurveyStatus | ''>('');
  const [responseFilter, setResponseFilter] = React.useState<'' | 'answered' | 'unanswered'>('');
  const [searchInput, setSearchInput] = React.useState('');
  const [appliedSearch, setAppliedSearch] = React.useState('');

  const [items, setItems] = React.useState<Survey[]>([]);
  const [hasMore, setHasMore] = React.useState(false);
  const [cursors, setCursors] = React.useState<Array<string | undefined>>([undefined]);
  const [isLoading, setIsLoading] = React.useState(true);
  const [error, setError] = React.useState<{ message: string; status: number | null } | null>(null);
  const [summary, setSummary] = React.useState<SurveySummary | null>(null);
  const { token: reloadToken, reload } = useReloadToken(setIsLoading, setError);

  const currentCursor = cursors[cursors.length - 1];
  const hasActiveFilters =
    searchInput.trim() !== '' || appliedSearch !== '' || status !== '' || responseFilter !== '';

  const [prevPred, setPrevPred] = React.useState({ scope, status, appliedSearch, responseFilter });
  if (
    prevPred.scope !== scope ||
    prevPred.status !== status ||
    prevPred.appliedSearch !== appliedSearch ||
    prevPred.responseFilter !== responseFilter
  ) {
    setPrevPred({ scope, status, appliedSearch, responseFilter });
    setCursors([undefined]);
    setIsLoading(true);
    setError(null);
  }

  React.useEffect(() => {
    let cancelled = false;

    listSurveys({
      cursor: currentCursor,
      limit: SURVEY_PAGE_SIZE,
      scope,
      ...(status === '' ? {} : { status }),
      ...(appliedSearch ? { search: appliedSearch } : {}),
      ...(responseFilter ? { response: responseFilter } : {}),
    })
      .then((result) => {
        if (cancelled) return;
        setItems(result.items ?? []);
        setHasMore(Boolean(result.hasMore));
        setIsLoading(false);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setItems([]);
        setHasMore(false);
        setError({
          message: err instanceof Error ? err.message : 'دریافت نظر‌سنجی‌ها با خطا مواجه شد.',
          status: err instanceof CoreApiError ? err.status : null,
        });
        setIsLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [currentCursor, scope, status, appliedSearch, responseFilter, reloadToken, realtimeVersion]);

  React.useEffect(() => {
    let cancelled = false;
    fetchSurveySummary()
      .then((result) => {
        if (!cancelled) setSummary(result);
      })
      .catch(() => {
        // Metrics are an enhancement over the list, never a blocker for it.
      });
    return () => {
      cancelled = true;
    };
  }, [reloadToken, realtimeVersion]);

  const goNext = () => {
    const last = items[items.length - 1];
    if (!hasMore || !last) return;
    setIsLoading(true);
    setError(null);
    setCursors((prev) => [...prev, last.id]);
  };

  const goPrevious = () => {
    if (cursors.length <= 1) return;
    setIsLoading(true);
    setError(null);
    setCursors((prev) => prev.slice(0, -1));
  };

  const canAuthor = items.some((item) => item.canManage) || permissions.includes(MANAGE_PERMISSION);
  const canViewResults =
    items.some((item) => item.canViewResults) || permissions.includes(RESULTS_PERMISSION);

  if (error?.status === 403) {
    return <CoreForbidden message="شما به بخش نظر‌سنجی‌ها دسترسی ندارید." />;
  }

  return (
    <div className={styles.register} dir="rtl" data-testid="surveys-register">
      <span className={styles.eyebrow}>
        <ClipboardList size={14} aria-hidden="true" />
        مشارکت و ارزیابی سازمانی
      </span>

      <div
        className="flex flex-wrap items-end justify-between gap-4"
        data-testid="surveys-list-heading"
      >
        <div>
          <h1 className="text-2xl font-semibold text-foreground">نظر‌سنجی‌ها</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            مدیریت نظرسنجی‌های سازمانی، مشارکت پرسنل و پایش نتایج
          </p>
        </div>
        {canAuthor && (
          <Link
            href="/home/surveys/new"
            data-testid="survey-create-link"
            className="inline-flex items-center gap-2 rounded-xl bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition hover:opacity-90 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            نظر‌سنجی جدید
          </Link>
        )}
      </div>

      <section
        aria-label="آمار نظرسنجی‌ها"
        className={styles.metrics}
        data-testid="surveys-summary"
        aria-busy={!summary}
      >
        <section className={styles.metric}>
          <div className={styles.metricTop}>
            <span>کل نظرسنجی‌ها</span>
            <span className={styles.metricIcon}>
              <ListChecks size={20} aria-hidden="true" />
            </span>
          </div>
          <div className={styles.metricValue}>
            {summary ? fa(summary.total) : '—'}
            <span>نظرسنجی</span>
          </div>
          <p>همهٔ نظرسنجی‌هایی که برای شما قابل مشاهده است</p>
        </section>
        <section className={styles.metric}>
          <div className={styles.metricTop}>
            <span>قابل پاسخ و فعال</span>
            <span className={styles.metricIcon} data-tone="success">
              <Bell size={20} aria-hidden="true" />
            </span>
          </div>
          <div className={styles.metricValue} data-tone="success">
            {summary ? fa(summary.answerableNow) : '—'}
            <span>نظرسنجی</span>
          </div>
          <p>منتشرشده و در بازهٔ زمانی پاسخ‌گویی</p>
        </section>
        <section className={styles.metric}>
          <div className={styles.metricTop}>
            <span>پاسخ داده‌شده توسط شما</span>
            <span className={styles.metricIcon} data-tone="muted">
              <CheckCircle2 size={20} aria-hidden="true" />
            </span>
          </div>
          <div className={styles.metricValue}>
            {summary ? fa(summary.respondedByMe) : '—'}
            <span>نظرسنجی</span>
          </div>
          <p>نظرسنجی‌هایی که پاسخ شما در آن‌ها ثبت شده</p>
        </section>
        <section className={styles.metric}>
          <div className={styles.metricTop}>
            <span>پیش‌نویس و خاتمه‌یافته</span>
            <span className={styles.metricIcon} data-tone="warning">
              <Archive size={20} aria-hidden="true" />
            </span>
          </div>
          <div className={styles.metricValue} data-tone="warning">
            {summary ? fa(summary.drafts) : '—'}
            <span>نظرسنجی</span>
          </div>
          <p>
            {canAuthor
              ? 'پیش‌نویس‌های آماده برای تکمیل یا انتشار'
              : 'فقط برای مدیران نظرسنجی قابل مشاهده است'}
          </p>
        </section>
      </section>

      <section aria-label="پالایه‌ها" className={styles.filters}>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            setAppliedSearch(searchInput.trim());
          }}
        >
          <label className="text-sm">
            <span className="text-muted-foreground">جستجو در عنوان یا توضیح</span>
            <input
              value={searchInput}
              maxLength={200}
              onChange={(event) => setSearchInput(event.target.value)}
              data-testid="survey-search-input"
              className="h-10 rounded-xl border border-border bg-background px-3 text-sm"
              placeholder="کد نظرسنجی، عنوان یا توضیحات…"
            />
          </label>
          <div className={styles.filterField}>
            <span id="surveys-scope-label" className="text-muted-foreground">
              نمایش
            </span>
            <CoreSelect
              ariaLabelledBy="surveys-scope-label"
              value={scope}
              onChange={(value) => setScope(value as NonNullable<SurveyQuery['scope']>)}
              testId="survey-scope-filter"
              options={SCOPE_OPTIONS}
              triggerClassName="flex h-10 w-full items-center justify-between gap-2 rounded-xl border border-border bg-background px-3 text-sm"
            />
          </div>
          <div className={styles.filterField}>
            <span id="surveys-status-label" className="text-muted-foreground">
              وضعیت
            </span>
            <CoreSelect
              ariaLabelledBy="surveys-status-label"
              value={status}
              onChange={(value) => setStatus(value as SurveyStatus | '')}
              testId="survey-status-filter"
              options={STATUS_OPTIONS}
              triggerClassName="flex h-10 w-full items-center justify-between gap-2 rounded-xl border border-border bg-background px-3 text-sm"
            />
          </div>
          <div className={styles.filterField}>
            <span id="surveys-response-label" className="text-muted-foreground">
              وضعیت پاسخ شما
            </span>
            <CoreSelect
              ariaLabelledBy="surveys-response-label"
              value={responseFilter}
              onChange={(value) => setResponseFilter(value as '' | 'answered' | 'unanswered')}
              testId="survey-response-filter"
              options={RESPONSE_OPTIONS}
              triggerClassName="flex h-10 w-full items-center justify-between gap-2 rounded-xl border border-border bg-background px-3 text-sm"
            />
          </div>
          <button
            type="submit"
            data-testid="survey-search-submit"
            className="inline-flex h-10 items-center rounded-xl bg-primary px-4 text-sm font-medium text-primary-foreground transition hover:bg-primary/90"
          >
            <Search size={16} aria-hidden="true" /> جستجو
          </button>
          {hasActiveFilters && (
            <button
              type="button"
              data-testid="survey-search-clear"
              onClick={() => {
                setSearchInput('');
                setAppliedSearch('');
                setStatus('');
                setResponseFilter('');
              }}
              className="inline-flex h-10 items-center rounded-xl border border-border px-4 text-sm font-medium text-foreground transition hover:bg-secondary"
            >
              <RotateCcw size={16} aria-hidden="true" /> پاک‌کردن فیلترها
            </button>
          )}
        </form>
      </section>

      {isLoading && <CoreLoading label="در حال بار‌گذاری نظر‌سنجی‌ها..." lines={4} />}
      {!isLoading && error && <CoreError message={error.message} onRetry={reload} />}
      {!isLoading && !error && items.length === 0 && (
        <CoreEmpty message="نظر‌سنجی‌ای برای نمایش وجود ندارد." />
      )}

      {!isLoading && !error && items.length > 0 && (
        <ul className={styles.cards} data-testid="survey-list">
          {items.map((survey) => {
            const rate = participationRate(survey, summary?.audienceSize);
            return (
              <li key={survey.id}>
                <article className={styles.card}>
                  <div className={styles.cardBadges}>
                    <span className={styles.identifier} dir="ltr">
                      #{survey.id.slice(0, 8)}
                    </span>
                    <div className={styles.badgeGroup}>
                      <SurveyStatusBadge status={survey.status} />
                      {survey.hasResponded && (
                        <span
                          data-testid="survey-responded"
                          className={styles.badge}
                          data-tone="responded"
                        >
                          <CheckCircle2 size={12} aria-hidden="true" /> پاسخ داده‌اید
                        </span>
                      )}
                      {survey.canRespond && (
                        <span className={styles.badge} data-tone="action">
                          نیازمند پاسخ شما
                        </span>
                      )}
                      {survey.isAnonymous && (
                        <span className={styles.badge} data-tone="anonymous">
                          پاسخ‌ها بدون نام نمایش داده می‌شوند
                        </span>
                      )}
                    </div>
                  </div>

                  <h2 className={styles.cardTitle}>
                    <ClipboardList size={18} aria-hidden="true" />
                    {survey.title}
                  </h2>
                  {survey.description && (
                    <p className={styles.cardDescription}>{survey.description}</p>
                  )}

                  <dl className={styles.cardMeta}>
                    <div className={styles.metaItem}>
                      <dt>ایجادکننده</dt>
                      <dd>
                        <strong>
                          <User size={14} aria-hidden="true" />
                          {surveyUserName(survey.createdBy)}
                        </strong>
                      </dd>
                    </div>
                    <div className={styles.metaItem}>
                      <dt>تعداد پرسش‌ها</dt>
                      <dd>
                        <strong>{fa(survey.questionCount)} پرسش</strong>
                      </dd>
                    </div>
                    <div className={styles.metaItem}>
                      <dt>تاریخ ایجاد</dt>
                      <dd>
                        <strong>{formatSurveyTime(survey.createdAt)}</strong>
                      </dd>
                    </div>
                    <div className={styles.metaItem}>
                      <dt>مهلت پاسخ</dt>
                      <dd>
                        <strong>{survey.endsAt ? formatSurveyTime(survey.endsAt) : '—'}</strong>
                      </dd>
                    </div>
                    <div className={`${styles.metaItem} ${styles.participation}`}>
                      <dt>
                        {survey.responseCount !== null
                          ? `مشارکت: ${fa(survey.responseCount)} پاسخ${rate !== null ? ` (٪${fa(rate)} از کاربران سازمان)` : ''}`
                          : canViewResults
                            ? 'مشارکت: —'
                            : 'مشارکت: نتایج فقط برای دارندگان مجوز مشاهده است'}
                      </dt>
                      {rate !== null && (
                        <dd>
                          <div
                            className={styles.progressTrack}
                            role="progressbar"
                            aria-valuemin={0}
                            aria-valuemax={100}
                            aria-valuenow={rate}
                            aria-label={`میزان مشارکت ٪${fa(rate)}`}
                          >
                            <div className={styles.progressFill} style={{ width: `${rate}%` }} />
                          </div>
                        </dd>
                      )}
                    </div>
                  </dl>

                  <div className={styles.cardActions}>
                    <div className={styles.actionGroup}>
                      {survey.canRespond && (
                        <Link href={`/home/surveys/${survey.id}`} className={styles.respond}>
                          <Pencil size={15} aria-hidden="true" />
                          شروع پاسخ‌گویی
                        </Link>
                      )}
                      {survey.hasResponded && (
                        <Link href={`/home/surveys/${survey.id}`} className={styles.ghostLink}>
                          <Eye size={15} aria-hidden="true" />
                          مشاهدهٔ پاسخ ثبت‌شده
                        </Link>
                      )}
                      {!survey.canRespond && !survey.hasResponded && (
                        <Link href={`/home/surveys/${survey.id}`} className={styles.ghostLink}>
                          <Eye size={15} aria-hidden="true" />
                          مشاهده
                        </Link>
                      )}
                      {survey.canViewResults && (
                        <Link href={`/home/surveys/${survey.id}`} className={styles.ghostLink}>
                          <FileText size={15} aria-hidden="true" />
                          نتایج و تحلیل آماری
                        </Link>
                      )}
                    </div>
                  </div>
                </article>
              </li>
            );
          })}
        </ul>
      )}

      {!isLoading && !error && (cursors.length > 1 || hasMore) && (
        <div className={styles.pagination}>
          <span>نمایش {fa(items.length)} نظرسنجی در این صفحه</span>
          <nav aria-label="صفحه‌بندی">
            <button
              type="button"
              onClick={goPrevious}
              disabled={cursors.length === 1}
              className={styles.pageButton}
            >
              <ChevronRight size={15} aria-hidden="true" /> صفحهٔ قبل
            </button>
            <button
              type="button"
              onClick={goNext}
              disabled={!hasMore}
              className={styles.pageButton}
            >
              صفحهٔ بعد <ChevronLeft size={15} aria-hidden="true" />
            </button>
          </nav>
        </div>
      )}
    </div>
  );
}
