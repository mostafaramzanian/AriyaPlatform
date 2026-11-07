'use client';

import * as React from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  ArrowRight,
  BarChart3,
  Calendar,
  CheckCircle2,
  ClipboardList,
  ListChecks,
  Pencil,
  ShieldCheck,
  Table,
  TrendingUp,
  User,
  Users,
} from 'lucide-react';

import { CoreApiError } from '@/lib/core-http';
import { useReloadToken } from '@/hooks/use-reload-token';
import { useRealtimeVersion } from '@/components/providers/RealtimeProvider';
import {
  MAX_ANSWER_TEXT,
  MAX_RATING,
  MIN_RATING,
  changeSurveyStatus,
  deleteSurvey,
  fetchSurveySummary,
  formatSurveyTime,
  getSurvey,
  markSurveyRead,
  getSurveyResults,
  isMultiSelect,
  sharePercent,
  submitSurveyResponse,
  surveyQuestionTypeLabel,
  surveyStatusLabel,
  surveyUserName,
  type SurveyDetail,
  type SurveyQuestion,
  type SurveyResults,
} from '@/lib/surveys-api';
import { CoreError, CoreForbidden, CoreLoading } from './CoreStates';
import { SurveyStatusBadge } from './CoreSurveysView';
import styles from './CoreSurveyDetailView.module.css';

/**
 * Phase 49H: survey detail, participation form and results panel.
 *
 * Three capabilities live on this page and they are gated three DIFFERENT ways, all
 * decided server-side and merely reflected here:
 *
 *  - participation — ungated by permission; `canRespond` is false once the window
 *    closes or the caller has already responded.
 *  - authoring     — `canManage`, backed by `admin.surveys.manage`.
 *  - results       — `canViewResults`, backed by the SEPARATE
 *    `admin.surveys.results`. A manager without it sees no results panel, and the
 *    panel's own 403 is reported rather than silently swallowed.
 *
 * Every question text, option label and free-text answer is rendered as text. No
 * `dangerouslySetInnerHTML` anywhere, including the results panel, which echoes
 * respondent-authored strings.
 */

/** Draft answers, keyed by question id. Only one branch is used per question type. */
interface AnswerDraft {
  optionIds: string[];
  textValue: string;
  ratingValue: number | null;
}

const EMPTY_DRAFT: AnswerDraft = { optionIds: [], textValue: '', ratingValue: null };

/**
 * Turns the draft map into the wire payload, dropping questions the user left blank.
 *
 * Blank optional answers are omitted rather than sent as empty values, so an untouched
 * optional question does not become a recorded empty answer. Required-but-blank is not
 * filtered out here — it is caught by `firstMissingRequired` before submit.
 */
function toAnswers(questions: SurveyQuestion[], drafts: Record<string, AnswerDraft>) {
  const answers: Array<{
    questionId: string;
    optionIds?: string[];
    textValue?: string;
    ratingValue?: number;
  }> = [];

  for (const question of questions) {
    const draft = drafts[question.id] ?? EMPTY_DRAFT;

    if (question.type === 'SINGLE_CHOICE' || question.type === 'MULTIPLE_CHOICE') {
      if (draft.optionIds.length > 0) {
        answers.push({ questionId: question.id, optionIds: draft.optionIds });
      }
      continue;
    }

    if (question.type === 'TEXT') {
      const trimmed = draft.textValue.trim();
      if (trimmed.length > 0) answers.push({ questionId: question.id, textValue: trimmed });
      continue;
    }

    if (draft.ratingValue !== null) {
      answers.push({ questionId: question.id, ratingValue: draft.ratingValue });
    }
  }

  return answers;
}

/** First required question with nothing filled in, or null when the form is complete. */
function firstMissingRequired(
  questions: SurveyQuestion[],
  drafts: Record<string, AnswerDraft>
): SurveyQuestion | null {
  for (const question of questions) {
    if (!question.isRequired) continue;
    const draft = drafts[question.id] ?? EMPTY_DRAFT;

    if (question.type === 'SINGLE_CHOICE' || question.type === 'MULTIPLE_CHOICE') {
      if (draft.optionIds.length === 0) return question;
    } else if (question.type === 'TEXT') {
      if (draft.textValue.trim().length === 0) return question;
    } else if (draft.ratingValue === null) {
      return question;
    }
  }

  return null;
}

export function CoreSurveyDetailView({ surveyId }: { surveyId: string }) {
  const realtimeVersion = useRealtimeVersion('surveys');
  const router = useRouter();
  const [survey, setSurvey] = React.useState<SurveyDetail | null>(null);
  const [isLoading, setIsLoading] = React.useState(true);
  const [error, setError] = React.useState<{ message: string; status: number | null } | null>(null);
  // Re-arms loading/cleared in the retry/submission handlers below (same commit
  // as the token bump), so the survey effect needs no in-effect setter resets.
  // First mount is covered by the initial `isLoading: true`.
  const { token: reloadToken, reload } = useReloadToken(setIsLoading, setError);
  // Record-change reset, synchronously during render (guarded by the previous
  // id) — never in the effect body (`react-hooks/set-state-in-effect`): drop
  // the stale survey and re-arm the survey read. The results states follow in
  // their own adjustment below (they key off the re-armed survey/data too).
  const [prevSurveyId, setPrevSurveyId] = React.useState(surveyId);
  if (prevSurveyId !== surveyId) {
    setPrevSurveyId(surveyId);
    setSurvey(null);
    setIsLoading(true);
    setError(null);
  }

  const [drafts, setDrafts] = React.useState<Record<string, AnswerDraft>>({});
  const [isSubmitting, setIsSubmitting] = React.useState(false);
  const [formError, setFormError] = React.useState<string | null>(null);
  const [submittedAt, setSubmittedAt] = React.useState<string | null>(null);

  const [results, setResults] = React.useState<SurveyResults | null>(null);
  const [resultsError, setResultsError] = React.useState<string | null>(null);
  const [isResultsLoading, setIsResultsLoading] = React.useState(false);

  const [statusBusy, setStatusBusy] = React.useState(false);
  const [statusError, setStatusError] = React.useState<string | null>(null);

  const [audienceSize, setAudienceSize] = React.useState<number | null>(null);
  const [resultsView, setResultsView] = React.useState<'chart' | 'table'>('chart');
  const [lastSyncedAt, setLastSyncedAt] = React.useState<Date | null>(null);

  React.useEffect(() => {
    let cancelled = false;

    getSurvey(surveyId)
      .then((data) => {
        if (cancelled) return;
        setSurvey(data);
        // Opening the page IS the explicit read action — marks the survey read
        // (unlike the realtime refetch effect below, which never marks). Failure
        // is non-blocking: the survey still renders, the badge just stays stale
        // until the next event.
        markSurveyRead(surveyId).catch(() => {});
        // Reset drafts to a clean map for exactly this survey's questions.
        const next: Record<string, AnswerDraft> = {};
        for (const question of data.questions) next[question.id] = { ...EMPTY_DRAFT };
        setDrafts(next);
        setIsLoading(false);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setSurvey(null);
        setError({
          message: err instanceof Error ? err.message : 'دریافت نظر‌سنجی با خطا مواجه شد.',
          status: err instanceof CoreApiError ? err.status : null,
        });
        setIsLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [surveyId, reloadToken]);

  React.useEffect(() => {
    if (realtimeVersion === 0) return;
    let cancelled = false;
    getSurvey(surveyId)
      .then((data) => {
        if (!cancelled) {
          setSurvey(data);
          setError(null);
        }
      })
      .catch((err: unknown) => {
        if (!cancelled && err instanceof CoreApiError && [403, 404].includes(err.status)) {
          setSurvey(null);
          setError({ message: 'این نظرسنجی دیگر در دسترس نیست.', status: err.status });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [surveyId, realtimeVersion]);

  // Results are fetched only when the server says this caller may read them, and only
  // after the survey itself resolves — never speculatively.
  //
  // Clears/re-arms happen synchronously during render, guarded by the inputs
  // that drive this read (the id change and the can-view gate) — never in the
  // effect body (`react-hooks/set-state-in-effect`): the effect below only
  // settles. The gate-close path also resets `isResultsLoading` so a
  // permission flip can never strand the spinner (`setResults(null)` alone
  // would leave the loading flag untouched).
  const canViewResults = survey?.canViewResults === true;
  const [prevResultsKey, setPrevResultsKey] = React.useState(canViewResults);
  if (prevResultsKey !== canViewResults) {
    setPrevResultsKey(canViewResults);
    if (canViewResults) {
      setResults(null);
      setResultsError(null);
      setIsResultsLoading(true);
    } else {
      setResults(null);
      setResultsError(null);
      setIsResultsLoading(false);
    }
  }
  const [prevResultsSurveyId, setPrevResultsSurveyId] = React.useState(surveyId);
  if (prevResultsSurveyId !== surveyId) {
    setPrevResultsSurveyId(surveyId);
    setResults(null);
    setResultsError(null);
    setIsResultsLoading(false);
  }

  React.useEffect(() => {
    if (!canViewResults) return;

    let cancelled = false;

    getSurveyResults(surveyId)
      .then((data) => {
        if (cancelled) return;
        setResults(data);
        setLastSyncedAt(new Date());
        setIsResultsLoading(false);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setResults(null);
        setResultsError(
          err instanceof CoreApiError && err.status === 403
            ? 'شما به نتایج این نظر‌سنجی دسترسی ندارید.'
            : 'دریافت نتایج با خطا مواجه شد.'
        );
        setIsResultsLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [surveyId, canViewResults, submittedAt, realtimeVersion]);

  // The participation-rate denominator is the tenant's user count — the same
  // `audienceSize` the register summary reports. Fetched only for a results
  // viewer; a participant never needs it.
  React.useEffect(() => {
    if (!canViewResults) return;
    let cancelled = false;
    fetchSurveySummary()
      .then((data) => {
        if (!cancelled) setAudienceSize(data.audienceSize);
      })
      .catch(() => {
        // The rate badge is optional; the results themselves are not blocked.
      });
    return () => {
      cancelled = true;
    };
  }, [canViewResults]);

  const setDraft = (questionId: string, patch: Partial<AnswerDraft>) => {
    setDrafts((prev) => ({
      ...prev,
      [questionId]: { ...(prev[questionId] ?? EMPTY_DRAFT), ...patch },
    }));
  };

  /** Multi-choice toggle. `maxSelections` is enforced here and again server-side. */
  const toggleOption = (question: SurveyQuestion, optionId: string) => {
    const current = drafts[question.id]?.optionIds ?? [];
    const isSelected = current.includes(optionId);

    if (!isMultiSelect(question)) {
      setDraft(question.id, { optionIds: isSelected ? [] : [optionId] });
      return;
    }

    if (isSelected) {
      setDraft(question.id, { optionIds: current.filter((id) => id !== optionId) });
      return;
    }

    const cap = question.maxSelections;
    if (typeof cap === 'number' && current.length >= cap) {
      setFormError(`برای این پرسش حداکثر ${cap.toLocaleString('fa-IR')} گزینه قابل انتخاب است.`);
      return;
    }

    setFormError(null);
    setDraft(question.id, { optionIds: [...current, optionId] });
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!survey || isSubmitting) return;

    const missing = firstMissingRequired(survey.questions, drafts);
    if (missing) {
      setFormError('پاسخ به پرسش‌های الزامی ضروری است.');
      return;
    }

    const answers = toAnswers(survey.questions, drafts);
    if (answers.length === 0) {
      setFormError('حداقل به یک پرسش پاسخ دهید.');
      return;
    }

    setIsSubmitting(true);
    setFormError(null);

    try {
      const result = await submitSurveyResponse(surveyId, answers);
      setSubmittedAt(result.submittedAt);
      // Re-read the survey so `hasResponded` / `canRespond` come from the server
      // rather than being assumed client-side. The results list re-reads off
      // `submittedAt` — re-armed here in the same commit (the removed in-effect
      // arm used to run one render later).
      setResults(null);
      setResultsError(null);
      setIsResultsLoading(true);
      reload();
    } catch (err: unknown) {
      // 409 means a response already exists. Retrying cannot succeed, so the state is
      // reported and the form is closed by the reload instead.
      if (err instanceof CoreApiError && err.status === 409) {
        setFormError('شما پیش‌تر به این نظر‌سنجی پاسخ داده‌اید.');
        reload();
      } else {
        setFormError(err instanceof Error ? err.message : 'ثبت پاسخ با خطا مواجه شد.');
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  /** Only transitions the server listed in `availableTransitions` are ever sent. */
  const handleStatusChange = async (next: 'PUBLISHED' | 'CLOSED') => {
    if (!survey || statusBusy) return;

    setStatusBusy(true);
    setStatusError(null);

    try {
      const updated = await changeSurveyStatus(surveyId, next);
      setSurvey(updated);
    } catch (err: unknown) {
      setStatusError(err instanceof Error ? err.message : 'تغییر وضعیت با خطا مواجه شد.');
    } finally {
      setStatusBusy(false);
    }
  };

  /** Deletion is offered only while DRAFT; a published survey is closed, not deleted. */
  const handleDelete = async () => {
    if (!survey || statusBusy) return;
    if (!window.confirm('این نظر‌سنجی پیش‌نویس حذف شود؟ این عمل بازگشت‌پذیر نیست.')) return;

    setStatusBusy(true);
    setStatusError(null);

    try {
      await deleteSurvey(surveyId);
      router.push('/home/surveys');
    } catch (err: unknown) {
      setStatusError(err instanceof Error ? err.message : 'حذف نظر‌سنجی با خطا مواجه شد.');
      setStatusBusy(false);
    }
  };

  if (isLoading) {
    return <CoreLoading label="در حال بار‌گذاری نظر‌سنجی..." lines={5} />;
  }

  if (error?.status === 403) {
    return <CoreForbidden message="شما به این نظر‌سنجی دسترسی ندارید." />;
  }

  if (error?.status === 404) {
    return <CoreError message="نظر‌سنجی مورد نظر یافت نشد." />;
  }

  if (error || !survey) {
    return <CoreError message={error?.message ?? 'نظر‌سنجی مورد نظر یافت نشد.'} onRetry={reload} />;
  }

  const responseCount = results?.responseCount ?? survey.responseCount ?? 0;
  const participationRate =
    canViewResults && audienceSize && audienceSize > 0
      ? Math.min(100, Math.round((responseCount / audienceSize) * 100))
      : null;

  return (
    <div className={styles.register} dir="rtl" data-testid="survey-detail-register">
      <div className={styles.crumbs}>
        <span>
          نظرسنجی‌های سازمانی /{' '}
          {survey.status === 'PUBLISHED' ? 'فعال' : surveyStatusLabel(survey.status)} / نتایج و
          تحلیل پاسخ‌ها
        </span>
        <Link href="/home/surveys" className={styles.backLink}>
          <ArrowRight size={15} aria-hidden="true" />
          بازگشت به فهرست نظرسنجی‌ها
        </Link>
      </div>

      <header className={styles.hero}>
        <div className={styles.heroTop}>
          <div className={styles.badgeGroup}>
            <SurveyStatusBadge status={survey.status} />
            <span className={styles.badge} data-tone="id" dir="ltr">
              ID: {survey.id.slice(0, 8)}
            </span>
            {survey.isAnonymous && (
              <span className={styles.badge} data-tone="anonymous">
                پاسخ‌ها بدون نام نمایش داده می‌شوند
              </span>
            )}
          </div>
          {survey.canManage && (
            <div className={styles.heroActions}>
              {survey.status === 'DRAFT' && (
                <Link href={`/home/surveys/${survey.id}/edit`}>
                  <Pencil size={15} aria-hidden="true" />
                  ویرایش
                </Link>
              )}
              {survey.availableTransitions
                .filter((next): next is 'PUBLISHED' | 'CLOSED' => next !== 'DRAFT')
                .map((next) => (
                  <button
                    key={next}
                    type="button"
                    onClick={() => handleStatusChange(next)}
                    disabled={statusBusy}
                    data-testid={`survey-transition-${next}`}
                  >
                    {next === 'PUBLISHED' ? 'انتشار نظرسنجی' : 'بستن نظرسنجی'}
                  </button>
                ))}
              {survey.status === 'DRAFT' && (
                <button
                  type="button"
                  onClick={handleDelete}
                  disabled={statusBusy}
                  data-danger="true"
                >
                  حذف پیش‌نویس
                </button>
              )}
            </div>
          )}
        </div>

        <h1>{survey.title}</h1>
        {survey.description && <p className={styles.heroDescription}>{survey.description}</p>}

        <div className={styles.heroMeta}>
          <div>
            <User size={14} aria-hidden="true" />
            سازنده: {surveyUserName(survey.createdBy)}
          </div>
          <div>
            <Calendar size={14} aria-hidden="true" />
            تاریخ ایجاد: {formatSurveyTime(survey.createdAt)}
          </div>
          {survey.startsAt && (
            <div>
              <Calendar size={14} aria-hidden="true" />
              شروع: {formatSurveyTime(survey.startsAt)}
            </div>
          )}
          {survey.endsAt && (
            <div>
              <Calendar size={14} aria-hidden="true" />
              پایان: {formatSurveyTime(survey.endsAt)}
            </div>
          )}
          <div>
            <ListChecks size={14} aria-hidden="true" />
            تعداد پرسش‌ها: {survey.questions.length.toLocaleString('fa-IR')}
          </div>
        </div>

        {statusError && (
          <p role="alert" className="text-sm text-destructive">
            {statusError}
          </p>
        )}
      </header>

      {survey.hasResponded && (
        <p data-testid="survey-already-responded" className={styles.notice} data-tone="success">
          <CheckCircle2 size={18} aria-hidden="true" />
          پاسخ شما ثبت شده است. هر کاربر تنها یک‌بار می‌تواند پاسخ دهد.
        </p>
      )}

      {survey.canViewResults && (
        <p className={styles.notice} data-tone="privacy">
          <ShieldCheck size={18} aria-hidden="true" />
          حریم خصوصی: <span>هویت پاسخ‌دهندگان برای مشاهده‌کنندگان نتایج نمایش داده نمی‌شود.</span>
        </p>
      )}

      {!survey.hasResponded && !survey.canRespond && (
        <p className={styles.notice} data-tone="privacy">
          <ShieldCheck size={18} aria-hidden="true" />
          در حال حاضر امکان پاسخ‌دهی به این نظر‌سنجی وجود ندارد.
        </p>
      )}

      {canViewResults && (
        <section className={styles.metrics} aria-label="شاخص‌های نظرسنجی">
          <section className={styles.metric}>
            <div className={styles.metricTop}>
              <span className={styles.metricIcon}>
                <Users size={18} aria-hidden="true" />
              </span>
              <span>کل پاسخ‌های ثبت‌شده</span>
            </div>
            <div className={styles.metricValue} data-tone="success">
              {results ? responseCount.toLocaleString('fa-IR') : '—'}
            </div>
            <p>تعداد پاسخ‌های ثبت‌شدهٔ معتبر</p>
          </section>
          <section className={styles.metric}>
            <div className={styles.metricTop}>
              <span className={styles.metricIcon} data-tone="success">
                <TrendingUp size={18} aria-hidden="true" />
              </span>
              <span>نرخ مشارکت</span>
            </div>
            <div className={styles.metricValue}>
              {participationRate !== null ? `٪${participationRate.toLocaleString('fa-IR')}` : '—'}
            </div>
            <p>نسبت پاسخ‌ها به کاربران سازمان</p>
          </section>
          <section className={styles.metric}>
            <div className={styles.metricTop}>
              <span className={styles.metricIcon}>
                <ListChecks size={18} aria-hidden="true" />
              </span>
              <span>تعداد پرسش‌ها</span>
            </div>
            <div className={styles.metricValue}>
              {survey.questions.length.toLocaleString('fa-IR')}
            </div>
            <p>پرسش‌های تعریف‌شده در این نظرسنجی</p>
          </section>
          <section className={styles.metric}>
            <div className={styles.metricTop}>
              <span className={styles.metricIcon} data-tone="warning">
                <Calendar size={18} aria-hidden="true" />
              </span>
              <span>مهلت پاسخ‌گویی</span>
            </div>
            <div className={styles.metricValue} style={{ fontSize: 18 }}>
              {survey.endsAt ? formatSurveyTime(survey.endsAt) : '—'}
            </div>
            <p>{survey.endsAt ? 'پایان بازهٔ پاسخ‌گویی' : 'بدون مهلت تعریف‌شده'}</p>
          </section>
        </section>
      )}

      {survey.canRespond && (
        <form onSubmit={handleSubmit} className="grid gap-4" data-testid="survey-response-form">
          {survey.questions.map((question, index) => {
            const draft = drafts[question.id] ?? EMPTY_DRAFT;

            return (
              <fieldset key={question.id} className={styles.formCard}>
                <legend className="px-1 text-sm font-bold text-foreground">
                  {(index + 1).toLocaleString('fa-IR')}. {question.text}
                  {question.isRequired && (
                    <span className="text-destructive" aria-hidden="true">
                      {' *'}
                    </span>
                  )}
                </legend>

                <p className="mt-1 text-xs text-muted-foreground">
                  {surveyQuestionTypeLabel(question.type)}
                  {isMultiSelect(question) && typeof question.maxSelections === 'number' && (
                    <>
                      {' — حداکثر '}
                      {question.maxSelections.toLocaleString('fa-IR')} گزینه
                    </>
                  )}
                </p>

                {(question.type === 'SINGLE_CHOICE' || question.type === 'MULTIPLE_CHOICE') && (
                  <div className="mt-3 grid gap-2">
                    {question.options.map((option) => (
                      <label
                        key={option.id}
                        className={styles.optionInput}
                        data-selected={draft.optionIds.includes(option.id)}
                      >
                        <input
                          type={isMultiSelect(question) ? 'checkbox' : 'radio'}
                          name={`question-${question.id}`}
                          checked={draft.optionIds.includes(option.id)}
                          onChange={() => toggleOption(question, option.id)}
                          className="h-4 w-4 accent-primary"
                        />
                        <span>{option.label}</span>
                      </label>
                    ))}
                  </div>
                )}

                {question.type === 'TEXT' && (
                  <div className="mt-3 space-y-1">
                    <textarea
                      value={draft.textValue}
                      onChange={(event) => setDraft(question.id, { textValue: event.target.value })}
                      maxLength={MAX_ANSWER_TEXT}
                      rows={4}
                      aria-label={question.text}
                      className="w-full rounded-xl border border-border bg-background px-3 py-2 text-sm text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    />
                    <p className="text-left text-[11px] text-muted-foreground">
                      {draft.textValue.length.toLocaleString('fa-IR')} /{' '}
                      {MAX_ANSWER_TEXT.toLocaleString('fa-IR')}
                    </p>
                  </div>
                )}

                {question.type === 'RATING' && (
                  <div className="mt-3 flex flex-wrap gap-2">
                    {Array.from(
                      { length: MAX_RATING - MIN_RATING + 1 },
                      (_, offset) => MIN_RATING + offset
                    ).map((value) => (
                      <button
                        key={value}
                        type="button"
                        onClick={() => setDraft(question.id, { ratingValue: value })}
                        aria-pressed={draft.ratingValue === value}
                        className={styles.ratingButton}
                      >
                        {value.toLocaleString('fa-IR')}
                      </button>
                    ))}
                  </div>
                )}
              </fieldset>
            );
          })}

          {formError && (
            <p role="alert" className="text-sm text-destructive">
              {formError}
            </p>
          )}

          <button
            type="submit"
            disabled={isSubmitting}
            data-testid="survey-submit"
            className={styles.submitButton}
          >
            {isSubmitting ? 'در حال ثبت…' : 'ثبت پاسخ'}
          </button>
        </form>
      )}

      {survey.canViewResults && (
        <section className="grid gap-4" data-testid="survey-results">
          <div className={styles.sectionHeading}>
            <h2>
              <BarChart3 size={18} aria-hidden="true" />
              نتایج تفصیلی نظرسنجی
              <span>
                {results ? `${results.questions.length.toLocaleString('fa-IR')} پرسش درج‌شده` : '—'}
              </span>
            </h2>
            {results &&
              results.questions.some((q) => q.options.length > 0 || q.type === 'RATING') && (
                <div className={styles.viewToggle} role="group" aria-label="حالت نمایش نتایج">
                  <button
                    type="button"
                    aria-pressed={resultsView === 'chart'}
                    onClick={() => setResultsView('chart')}
                  >
                    <BarChart3 size={13} aria-hidden="true" /> نمودار
                  </button>
                  <button
                    type="button"
                    aria-pressed={resultsView === 'table'}
                    onClick={() => setResultsView('table')}
                  >
                    <Table size={13} aria-hidden="true" /> جدول
                  </button>
                </div>
              )}
          </div>

          {isResultsLoading && <CoreLoading label="در حال بار‌گذاری نتایج..." lines={3} />}

          {!isResultsLoading && resultsError && <CoreError message={resultsError} />}

          {!isResultsLoading && !resultsError && results && (
            <>
              <p className="text-sm text-muted-foreground">
                تعداد پاسخ‌ها: {results.responseCount.toLocaleString('fa-IR')}
              </p>
              <div className="grid gap-4">
                {results.questions.map((question) => {
                  const maxCount =
                    question.options.length > 0
                      ? Math.max(...question.options.map((o) => o.count))
                      : question.ratingDistribution.length > 0
                        ? Math.max(...question.ratingDistribution.map((b) => b.count))
                        : 0;
                  const optionRows = [
                    ...question.options.map((o) => ({
                      id: o.optionId,
                      label: o.label,
                      count: o.count,
                    })),
                    ...question.ratingDistribution.map((b) => ({
                      id: `rating-${b.value}`,
                      label: b.value.toLocaleString('fa-IR'),
                      count: b.count,
                    })),
                  ];
                  return (
                    <article key={question.questionId} className={styles.resultCard}>
                      <div className={styles.resultHead}>
                        <h3 className={styles.resultTitle}>
                          <ClipboardList size={16} aria-hidden="true" />
                          <span>
                            {question.text}
                            <p>
                              {surveyQuestionTypeLabel(question.type)}
                              {question.type === 'RATING' && question.ratingAverage !== null
                                ? ` — میانگین ${question.ratingAverage.toLocaleString('fa-IR', { maximumFractionDigits: 2 })}`
                                : ''}
                            </p>
                          </span>
                        </h3>
                        <div className={styles.badgeGroup}>
                          <span className={styles.badge}>
                            {surveyQuestionTypeLabel(question.type)}
                          </span>
                          <span className={styles.badge} data-tone="id">
                            پاسخ‌داده‌شده: {question.answeredCount.toLocaleString('fa-IR')}
                          </span>
                        </div>
                      </div>

                      {optionRows.length > 0 && resultsView === 'chart' && (
                        <ul className="grid gap-3">
                          {optionRows.map((option) => {
                            const percent = sharePercent(option.count, question.answeredCount);
                            const isLeader = option.count === maxCount && maxCount > 0;
                            return (
                              <li
                                key={option.id}
                                className={styles.optionRow}
                                data-leader={isLeader}
                              >
                                <div className={styles.optionTop}>
                                  <strong>
                                    {isLeader ? (
                                      <CheckCircle2 size={14} aria-hidden="true" />
                                    ) : (
                                      <span className="inline-block h-3.5 w-3.5 rounded-full border border-border" />
                                    )}
                                    {option.label}
                                  </strong>
                                  <span className={styles.optionPct}>
                                    {percent.toLocaleString('fa-IR')}٪
                                    <small>
                                      {option.count.toLocaleString('fa-IR')} (
                                      {percent.toLocaleString('fa-IR')}٪)
                                    </small>
                                  </span>
                                </div>
                                <div
                                  className={styles.progressTrack}
                                  role="progressbar"
                                  aria-valuemin={0}
                                  aria-valuemax={100}
                                  aria-valuenow={percent}
                                  aria-label={`سهم ${option.label} ٪${percent.toLocaleString('fa-IR')}`}
                                >
                                  <div
                                    className={styles.progressFill}
                                    style={{ width: `${percent}%` }}
                                  />
                                </div>
                                <div className={styles.optionFoot}>
                                  <span>{isLeader ? 'بیشترین فراوانی پاسخ' : ' '}</span>
                                  <span>
                                    {option.count > 0
                                      ? `${option.count.toLocaleString('fa-IR')} مورد`
                                      : 'بدون ثبت بازخورد منفی'}
                                  </span>
                                </div>
                              </li>
                            );
                          })}
                        </ul>
                      )}

                      {optionRows.length > 0 && resultsView === 'table' && (
                        <table className={styles.resultsTable}>
                          <thead>
                            <tr>
                              <th>گزینه</th>
                              <th>تعداد رأی</th>
                              <th>سهم</th>
                            </tr>
                          </thead>
                          <tbody>
                            {optionRows.map((option) => (
                              <tr key={option.id}>
                                <td>{option.label}</td>
                                <td>{option.count.toLocaleString('fa-IR')}</td>
                                <td>
                                  {sharePercent(
                                    option.count,
                                    question.answeredCount
                                  ).toLocaleString('fa-IR')}
                                  ٪
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      )}

                      {question.type === 'TEXT' && (
                        <ul className={styles.textAnswers}>
                          {question.textAnswers.length === 0 && (
                            <li className="text-xs text-muted-foreground">
                              پاسخ متنی ثبت نشده است.
                            </li>
                          )}
                          {question.textAnswers.map((answer, index) => (
                            <li key={index}>{answer}</li>
                          ))}
                        </ul>
                      )}
                    </article>
                  );
                })}
              </div>

              {lastSyncedAt && (
                <p className={styles.syncNote}>
                  <CheckCircle2 size={13} aria-hidden="true" />
                  آخرین همگام‌سازی نتایج:{' '}
                  {lastSyncedAt.toLocaleTimeString('fa-IR', {
                    hour: '2-digit',
                    minute: '2-digit',
                  })}{' '}
                  — با رویدادهای بی‌درنگ به‌روزرسانی می‌شود
                </p>
              )}
            </>
          )}
        </section>
      )}
    </div>
  );
}
