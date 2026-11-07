'use client';

import * as React from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  ArrowRight,
  ArrowLeft,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock3,
  Copy,
  Eye,
  FileText,
  ListChecks,
  Plus,
  Save,
  ShieldCheck,
  Star,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import * as Dialog from '@radix-ui/react-dialog';
import styles from './CoreSurveyEditorView.module.css';
import { JalaliDateInput } from '@/components/ui/jalali-date-input';
import { toEnDigits } from '@/lib/jalali';

import { CoreApiError } from '@/lib/core-http';
import { useReloadToken } from '@/hooks/use-reload-token';
import { useRealtimeVersion } from '@/components/providers/RealtimeProvider';
import {
  MAX_OPTIONS_PER_QUESTION,
  MAX_OPTION_LABEL,
  MAX_QUESTIONS_PER_SURVEY,
  MAX_QUESTION_TEXT,
  MAX_SURVEY_DESCRIPTION,
  MAX_SURVEY_TITLE,
  createSurvey,
  changeSurveyStatus,
  getSurvey,
  surveyQuestionTypeLabel,
  updateSurvey,
  type SurveyInput,
  type SurveyQuestionInput,
  type SurveyQuestionType,
} from '@/lib/surveys-api';
import { useCorePermissions } from './useCorePermissions';
import { CoreError, CoreForbidden, CoreLoading } from './CoreStates';

/**
 * Phase 49H: questionnaire builder, shared by `/home/surveys/new` and
 * `/home/surveys/[id]/edit`.
 *
 * Gating: the page is hidden behind `admin.surveys.manage` via `useCorePermissions`,
 * which is presentation-only — `POST /surveys` and `PATCH /surveys/:id` enforce the
 * same permission server-side, and editing is additionally refused once the survey has
 * left DRAFT.
 *
 * On edit, submitting sends the WHOLE `questions` array because the backend replaces
 * the questionnaire wholesale; a partial patch cannot express deletion or reordering.
 * That also means editing after publication is impossible by design, so this view
 * reports the server's 409 rather than trying to merge.
 *
 * `status` is never part of the payload: creation always yields a DRAFT and lifecycle
 * moves happen on the detail page through `availableTransitions`.
 */

const MANAGE_PERMISSION = 'admin.surveys.manage';

const QUESTION_TYPES: SurveyQuestionType[] = ['SINGLE_CHOICE', 'MULTIPLE_CHOICE', 'TEXT', 'RATING'];

/** A question while being edited. `key` is local only and never sent. */
interface DraftQuestion {
  key: string;
  type: SurveyQuestionType;
  text: string;
  isRequired: boolean;
  /** Empty means "no cap"; only meaningful for MULTIPLE_CHOICE. */
  maxSelections: string;
  options: Array<{ key: string; label: string }>;
}

let keyCounter = 0;
const nextKey = () => `q${++keyCounter}`;

function blankOption() {
  return { key: nextKey(), label: '' };
}

function blankQuestion(): DraftQuestion {
  return {
    key: nextKey(),
    type: 'SINGLE_CHOICE',
    text: '',
    isRequired: true,
    maxSelections: '',
    options: [blankOption(), blankOption()],
  };
}

function isChoice(type: SurveyQuestionType): boolean {
  return type === 'SINGLE_CHOICE' || type === 'MULTIPLE_CHOICE';
}

/**
 * Validates the whole form against the same bounds the DTO enforces, so the common
 * mistakes are reported inline instead of coming back as a 400. The server remains the
 * authority: this is a convenience check, not the enforcement point.
 */
function validate(title: string, description: string, questions: DraftQuestion[]): string | null {
  const trimmedTitle = title.trim();
  if (trimmedTitle.length === 0) return 'عنوان نظر‌سنجی الزامی است.';
  if (trimmedTitle.length > MAX_SURVEY_TITLE) {
    return `عنوان نمی‌تواند بیش از ${MAX_SURVEY_TITLE.toLocaleString('fa-IR')} نویسه باشد.`;
  }
  if (description.trim().length > MAX_SURVEY_DESCRIPTION) {
    return `توضیحات نمی‌تواند بیش از ${MAX_SURVEY_DESCRIPTION.toLocaleString('fa-IR')} نویسه باشد.`;
  }
  if (questions.length === 0) return 'حداقل یک پرسش لازم است.';
  if (questions.length > MAX_QUESTIONS_PER_SURVEY) {
    return `حداکثر ${MAX_QUESTIONS_PER_SURVEY.toLocaleString('fa-IR')} پرسش مجاز است.`;
  }

  for (let index = 0; index < questions.length; index += 1) {
    const question = questions[index];
    const position = (index + 1).toLocaleString('fa-IR');

    if (question.text.trim().length === 0) return `متن پرسش ${position} الزامی است.`;
    if (question.text.trim().length > MAX_QUESTION_TEXT) {
      return `متن پرسش ${position} بیش از حد مجاز است.`;
    }

    if (!isChoice(question.type)) continue;

    const labels = question.options.map((option) => option.label.trim());
    if (labels.some((label) => label.length === 0)) {
      return `گزینه‌های پرسش ${position} نمی‌توانند خالی باشند.`;
    }
    if (labels.length < 2) return `پرسش ${position} حداقل به دو گزینه نیاز دارد.`;
    if (labels.length > MAX_OPTIONS_PER_QUESTION) {
      return `پرسش ${position} بیش از ${MAX_OPTIONS_PER_QUESTION.toLocaleString('fa-IR')} گزینه دارد.`;
    }
    if (labels.some((label) => label.length > MAX_OPTION_LABEL)) {
      return `یکی از گزینه‌های پرسش ${position} بیش از حد مجاز است.`;
    }
    // Duplicate labels are rejected by the backend's per-question unique index.
    if (new Set(labels).size !== labels.length) {
      return `گزینه‌های پرسش ${position} تکراری هستند.`;
    }

    if (question.type === 'MULTIPLE_CHOICE' && question.maxSelections.trim().length > 0) {
      const cap = Number(question.maxSelections);
      if (!Number.isInteger(cap) || cap < 1 || cap > labels.length) {
        return `حداکثر انتخاب پرسش ${position} باید عددی بین ۱ و تعداد گزینه‌ها باشد.`;
      }
    }
  }

  return null;
}

/** Draft questions → wire payload. Ordering is positional; no `order` field is sent. */
function toQuestionInputs(questions: DraftQuestion[]): SurveyQuestionInput[] {
  return questions.map((question) => {
    const base: SurveyQuestionInput = {
      type: question.type,
      text: question.text.trim(),
      isRequired: question.isRequired,
    };

    if (!isChoice(question.type)) return base;

    base.options = question.options.map((option) => ({ label: option.label.trim() }));

    if (question.type === 'MULTIPLE_CHOICE' && question.maxSelections.trim().length > 0) {
      base.maxSelections = Number(question.maxSelections);
    }

    return base;
  });
}

function SurveyTimeInput({
  value,
  onChange,
  label,
  disabled,
}: {
  value: string;
  onChange: (value: string) => void;
  label: string;
  disabled: boolean;
}) {
  const [hour = '', minute = ''] = value.split(':');
  const update = (part: 'hour' | 'minute', raw: string, pad = false) => {
    const digits = toEnDigits(raw);
    if (!/^\d{0,2}$/.test(digits)) return;
    const next = pad && digits ? digits.padStart(2, '0') : digits;
    const h = part === 'hour' ? next : hour;
    const m = part === 'minute' ? next : minute;
    onChange(h || m ? `${h}:${m}` : '');
  };
  return (
    <div className={styles.timeInput} role="group" aria-label={`زمان ${label}`} dir="ltr">
      <input
        type="text"
        inputMode="numeric"
        maxLength={2}
        pattern="(?:[01]?[0-9]|2[0-3])"
        aria-label={`ساعت ${label}`}
        placeholder="ساعت"
        value={hour}
        disabled={disabled}
        onChange={(event) => update('hour', event.target.value)}
        onBlur={() => update('hour', hour, true)}
      />
      <span aria-hidden="true">:</span>
      <input
        type="text"
        inputMode="numeric"
        maxLength={2}
        pattern="[0-5]?[0-9]"
        aria-label={`دقیقه ${label}`}
        placeholder="دقیقه"
        value={minute}
        disabled={disabled}
        onChange={(event) => update('minute', event.target.value)}
        onBlur={() => update('minute', minute, true)}
      />
    </div>
  );
}

function localSchedule(date: string, time: string, fallback: string) {
  return date
    ? `${date.split('T')[0]}T${(time || fallback)
        .split(':')
        .map((part) => part.padStart(2, '0'))
        .join(':')}`
    : '';
}

export function CoreSurveyEditorView({ surveyId }: { surveyId?: string }) {
  const router = useRouter();
  const realtimeVersion = useRealtimeVersion('surveys');
  const loadedVersion = React.useRef<string | null>(null);
  const [remoteChanged, setRemoteChanged] = React.useState(false);
  const isEdit = typeof surveyId === 'string' && surveyId.length > 0;
  const { permissions, isLoading: isPermissionsLoading } = useCorePermissions(true);
  const canManage = permissions.includes(MANAGE_PERMISSION);

  const [title, setTitle] = React.useState('');
  const [description, setDescription] = React.useState('');
  const [isAnonymous, setIsAnonymous] = React.useState(false);
  // `datetime-local` values; converted to ISO on submit and omitted when blank.
  const [startsAt, setStartsAt] = React.useState('');
  const [endsAt, setEndsAt] = React.useState('');
  const [startsTime, setStartsTime] = React.useState('');
  const [endsTime, setEndsTime] = React.useState('');
  const [questions, setQuestions] = React.useState<DraftQuestion[]>(() => [blankQuestion()]);

  const [isLoading, setIsLoading] = React.useState(isEdit);
  const [loadError, setLoadError] = React.useState<{
    message: string;
    status: number | null;
  } | null>(null);
  // Re-arms loading/cleared in the retry handler (same commit as the token
  // bump), so the load effect needs no in-effect setter resets.
  const { token: reloadToken, reload } = useReloadToken(setIsLoading, setLoadError);
  // Record-change reset, synchronously during render (guarded by the previous
  // id) — never in the effect body (`react-hooks/set-state-in-effect`): re-arm
  // the load. First mount is covered by the initial `isLoading: isEdit`.
  const [prevSurveyId, setPrevSurveyId] = React.useState(surveyId);
  if (prevSurveyId !== surveyId) {
    setPrevSurveyId(surveyId);
    setIsLoading(true);
    setLoadError(null);
  }
  const [isSaving, setIsSaving] = React.useState(false);
  const [formError, setFormError] = React.useState<string | null>(null);
  const [activeQuestion, setActiveQuestion] = React.useState<string | null>(null);
  const [previewOpen, setPreviewOpen] = React.useState(false);
  const [previewAnswers, setPreviewAnswers] = React.useState<Record<string, string | string[]>>({});
  const [savedDraftId, setSavedDraftId] = React.useState<string | null>(null);
  const saving = React.useRef(false);
  const estimatedMinutes = Math.max(
    1,
    Math.ceil(
      questions.reduce((seconds, question) => seconds + (question.type === 'TEXT' ? 60 : 20), 0) /
        60
    )
  );

  /** `datetime-local` needs `YYYY-MM-DDTHH:mm` in local time, not the raw ISO string. */
  const toLocalInput = (iso: string | null): string => {
    if (!iso) return '';
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return '';
    const pad = (value: number) => String(value).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(
      date.getHours()
    )}:${pad(date.getMinutes())}`;
  };

  React.useEffect(() => {
    if (!isEdit || !canManage) return;

    let cancelled = false;

    getSurvey(surveyId)
      .then((survey) => {
        if (cancelled) return;

        loadedVersion.current = survey.updatedAt;
        setRemoteChanged(false);
        setTitle(survey.title);
        setDescription(survey.description ?? '');
        setIsAnonymous(survey.isAnonymous);
        setStartsAt(toLocalInput(survey.startsAt));
        setEndsAt(toLocalInput(survey.endsAt));
        setStartsTime(toLocalInput(survey.startsAt).split('T')[1] || '');
        setEndsTime(toLocalInput(survey.endsAt).split('T')[1] || '');
        setQuestions(
          survey.questions.map((question) => ({
            key: nextKey(),
            type: question.type,
            text: question.text,
            isRequired: question.isRequired,
            maxSelections: question.maxSelections === null ? '' : String(question.maxSelections),
            options: question.options.map((option) => ({
              key: nextKey(),
              label: option.label,
            })),
          }))
        );

        // A non-DRAFT survey cannot be edited at all — say so instead of presenting a
        // form whose every submission would 409.
        if (survey.status !== 'DRAFT') {
          setLoadError({
            message: 'تنها نظر‌سنجی‌های پیش‌نویس قابل ویرایش هستند.',
            status: 409,
          });
        }

        setIsLoading(false);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setLoadError({
          message: err instanceof Error ? err.message : 'دریافت نظر‌سنجی با خطا مواجه شد.',
          status: err instanceof CoreApiError ? err.status : null,
        });
        setIsLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [isEdit, canManage, surveyId, reloadToken]);

  React.useEffect(() => {
    if (!isEdit || !canManage || realtimeVersion === 0 || !loadedVersion.current) return;
    let cancelled = false;
    getSurvey(surveyId)
      .then((survey) => {
        if (!cancelled && (survey.updatedAt !== loadedVersion.current || survey.status !== 'DRAFT'))
          setRemoteChanged(true);
      })
      .catch((error: unknown) => {
        if (!cancelled && error instanceof CoreApiError && [403, 404].includes(error.status))
          setRemoteChanged(true);
      });
    return () => {
      cancelled = true;
    };
  }, [isEdit, canManage, surveyId, realtimeVersion]);

  const patchQuestion = (key: string, patch: Partial<DraftQuestion>) => {
    setQuestions((prev) =>
      prev.map((question) => (question.key === key ? { ...question, ...patch } : question))
    );
  };

  const addQuestion = (type: SurveyQuestionType = 'SINGLE_CHOICE') => {
    if (questions.length >= MAX_QUESTIONS_PER_SURVEY) return;
    const question = { ...blankQuestion(), type };
    setQuestions((prev) => [...prev, question]);
    setActiveQuestion(question.key);
  };

  const duplicateQuestion = (question: DraftQuestion) => {
    if (questions.length >= MAX_QUESTIONS_PER_SURVEY) return;
    const copy = {
      ...question,
      key: nextKey(),
      options: question.options.map((option) => ({ ...option, key: nextKey() })),
    };
    setQuestions((prev) => {
      const next = [...prev];
      next.splice(prev.findIndex((item) => item.key === question.key) + 1, 0, copy);
      return next;
    });
    setActiveQuestion(copy.key);
  };

  const removeQuestion = (key: string) => {
    setQuestions((prev) => (prev.length <= 1 ? prev : prev.filter((q) => q.key !== key)));
  };

  const moveQuestion = (index: number, delta: -1 | 1) => {
    setQuestions((prev) => {
      const target = index + delta;
      if (target < 0 || target >= prev.length) return prev;
      const next = [...prev];
      [next[index], next[target]] = [next[target], next[index]];
      return next;
    });
  };

  const addOption = (key: string) => {
    setQuestions((prev) =>
      prev.map((question) =>
        question.key === key && question.options.length < MAX_OPTIONS_PER_QUESTION
          ? { ...question, options: [...question.options, blankOption()] }
          : question
      )
    );
  };

  const removeOption = (questionKey: string, optionKey: string) => {
    setQuestions((prev) =>
      prev.map((question) =>
        question.key === questionKey && question.options.length > 2
          ? { ...question, options: question.options.filter((o) => o.key !== optionKey) }
          : question
      )
    );
  };

  const patchOption = (questionKey: string, optionKey: string, label: string) => {
    setQuestions((prev) =>
      prev.map((question) =>
        question.key === questionKey
          ? {
              ...question,
              options: question.options.map((option) =>
                option.key === optionKey ? { ...option, label } : option
              ),
            }
          : question
      )
    );
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (saving.current) return;
    if (remoteChanged) {
      setFormError(
        'این نظرسنجی در نشست دیگری تغییر کرده است. پیش از ذخیره، نسخهٔ جدید را بررسی کنید.'
      );
      return;
    }
    const publish =
      (event.nativeEvent as SubmitEvent).submitter?.getAttribute('data-intent') === 'publish';

    const problem = validate(title, description, questions);
    if (problem) {
      setFormError(problem);
      return;
    }

    for (const [date, time, label] of [
      [startsAt, startsTime, 'شروع'],
      [endsAt, endsTime, 'پایان'],
    ]) {
      if (time && !/^(?:[01]?[0-9]|2[0-3]):[0-5]?[0-9]$/.test(time)) {
        setFormError(`ساعت و دقیقهٔ ${label} را کامل و معتبر وارد کنید.`);
        return;
      }
      if (time && !date) {
        setFormError(`برای زمان ${label}، تاریخ را نیز انتخاب کنید.`);
        return;
      }
    }
    const startLocal = localSchedule(startsAt, startsTime, '00:00');
    const endLocal = localSchedule(endsAt, endsTime, '23:59');

    // A window whose end precedes its start is rejected by the backend; catching it
    // here keeps the message specific.
    if (startLocal && endLocal && new Date(endLocal) <= new Date(startLocal)) {
      setFormError('زمان پایان باید بعد از زمان شروع باشد.');
      return;
    }

    const payload: SurveyInput = {
      title: title.trim(),
      isAnonymous,
      questions: toQuestionInputs(questions),
    };

    const trimmedDescription = description.trim();
    if (trimmedDescription.length > 0) payload.description = trimmedDescription;
    if (startLocal) payload.startsAt = new Date(startLocal).toISOString();
    if (endLocal) payload.endsAt = new Date(endLocal).toISOString();

    saving.current = true;
    setIsSaving(true);
    setFormError(null);

    try {
      const existingId = isEdit ? surveyId : savedDraftId;
      const saved = existingId
        ? await updateSurvey(existingId, payload)
        : await createSurvey(payload);
      setSavedDraftId(saved.id);
      if (publish) {
        try {
          await changeSurveyStatus(saved.id, 'PUBLISHED');
        } catch {
          setFormError(
            'پیش‌نویس ذخیره شد، اما انتشار انجام نشد. برای بررسی وضعیت یا تلاش دوباره، به جزئیات نظرسنجی بروید.'
          );
          setIsSaving(false);
          saving.current = false;
          return;
        }
      }
      router.push(`/home/surveys/${saved.id}`);
    } catch (err: unknown) {
      if (err instanceof CoreApiError && err.status === 409) {
        setFormError('این نظر‌سنجی دیگر قابل ویرایش نیست.');
      } else {
        setFormError(err instanceof Error ? err.message : 'ذخیره نظر‌سنجی با خطا مواجه شد.');
      }
      setIsSaving(false);
      saving.current = false;
    }
  };

  if (isPermissionsLoading) {
    return <CoreLoading label="در حال بررسی دسترسی..." lines={3} />;
  }

  if (!canManage) {
    return <CoreForbidden message="شما اجازه ساخت یا ویرایش نظر‌سنجی را ندارید." />;
  }

  if (isLoading) {
    return <CoreLoading label="در حال بار‌گذاری نظر‌سنجی..." lines={5} />;
  }

  if (loadError?.status === 403) {
    return <CoreForbidden message="شما به این نظر‌سنجی دسترسی ندارید." />;
  }

  if (loadError) {
    return (
      <div className="space-y-4">
        <CoreError
          message={loadError.message}
          {...(loadError.status === 409 ? {} : { onRetry: reload })}
        />
        <Link
          href={isEdit ? `/home/surveys/${surveyId}` : '/home/surveys'}
          className="inline-flex items-center gap-1 text-sm text-muted-foreground transition hover:text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <ArrowRight className="h-4 w-4" aria-hidden="true" />
          بازگشت
        </Link>
      </div>
    );
  }

  return (
    <form
      onSubmit={handleSubmit}
      className={styles.editor}
      data-testid="survey-editor"
      dir="rtl"
      aria-busy={isSaving}
    >
      <div className={styles.toolbar}>
        <div className={styles.breadcrumb}>
          <Link href="/home/surveys">
            <ArrowRight size={16} aria-hidden="true" />
            بازگشت به فهرست نظرسنجی‌ها
          </Link>
          <span aria-hidden="true">/</span>
          <span className={styles.badge}>{isEdit ? 'ویرایش نظرسنجی' : 'ایجاد نظرسنجی جدید'}</span>
        </div>
        <div className={styles.actions}>
          <button type="button" onClick={() => setPreviewOpen(true)}>
            <Eye size={16} aria-hidden="true" />
            پیش‌نمایش فرم
          </button>
        </div>
      </div>

      <header className={styles.heading}>
        <div>
          <span className={styles.badge}>
            <span className={styles.blueDot} />
            فرم‌ها و ارزیابی‌های سازمانی
          </span>
          <h1>{isEdit ? 'ویرایش نظرسنجی' : 'ایجاد نظرسنجی جدید'}</h1>
          <p>
            نظرسنجی به‌صورت پیش‌نویس ذخیره می‌شود. پس از انتشار، پرسش‌ها دیگر قابل ویرایش نیستند.
          </p>
        </div>
        <span className={styles.estimate}>
          <Clock3 size={14} aria-hidden="true" />
          تخمین زمان پاسخ: <strong>{estimatedMinutes.toLocaleString('fa-IR')} دقیقه</strong>
        </span>
      </header>

      {remoteChanged && (
        <div role="status" className={styles.remoteNotice}>
          این نظرسنجی در نشست دیگری تغییر کرده است. متن واردشدهٔ شما حفظ شده است؛ پیش از ادامه،{' '}
          <Link href={`/home/surveys/${surveyId}`}>نسخهٔ جدید را بررسی کنید</Link>.
        </div>
      )}
      <fieldset disabled={isSaving} className={styles.formBody}>
        <section className={`core-card ${styles.settings}`}>
          <div className={styles.sectionHeading}>
            <div className={styles.sectionTitle}>
              <span className={styles.sectionIcon}>
                <FileText size={18} aria-hidden="true" />
              </span>
              <div>
                <h2>اطلاعات و تنظیمات پایه نظرسنجی</h2>
                <p>مشخصات اصلی، بازهٔ زمانی و حریم خصوصی پاسخ‌دهندگان</p>
              </div>
            </div>
            <span className={styles.sectionNumber}>بخش ۱ از ۲</span>
          </div>
          <div className="space-y-1">
            <div className={styles.labelRow}>
              <label htmlFor="survey-title" className="block text-sm text-foreground">
                عنوان{' '}
                <span aria-hidden="true" className={styles.required}>
                  *
                </span>
              </label>
              <span>
                {title.length.toLocaleString('fa-IR')} / {MAX_SURVEY_TITLE.toLocaleString('fa-IR')}{' '}
                نویسه
              </span>
            </div>
            <input
              id="survey-title"
              aria-label="عنوان"
              type="text"
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              maxLength={MAX_SURVEY_TITLE}
              placeholder="مثال: ارزیابی رضایت کارکنان از خدمات سازمان"
              required
              className="w-full rounded-xl border border-border bg-background px-3 py-2 text-sm text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
          </div>

          <div className="space-y-1">
            <div className={styles.labelRow}>
              <label htmlFor="survey-description" className="block text-sm text-foreground">
                توضیحات
              </label>
              <span>راهنمای شرکت‌کنندگان</span>
            </div>
            <textarea
              id="survey-description"
              value={description}
              onChange={(event) => setDescription(event.target.value)}
              maxLength={MAX_SURVEY_DESCRIPTION}
              rows={3}
              className="w-full rounded-xl border border-border bg-background px-3 py-2 text-sm text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
          </div>

          <div className={styles.schedule}>
            <div className="space-y-1">
              <span className={styles.fieldLabel}>جامعهٔ پاسخ‌دهندگان</span>
              <div className={styles.audience}>
                <Users size={16} aria-hidden="true" />
                کاربران سازمان شما
              </div>
              <p className={styles.hint}>دسترسی بر اساس سازمان و وضعیت انتشار تعیین می‌شود.</p>
            </div>
            <div className="space-y-1">
              <label htmlFor="survey-starts" className="block text-sm text-foreground">
                زمان شروع (اختیاری)
              </label>
              <div className={styles.dateTimeField}>
                <JalaliDateInput
                  id="survey-starts"
                  value={startsAt.split('T')[0]}
                  onChange={(event) => setStartsAt(event.target.value)}
                  showTodayShortcut
                  placeholder="تاریخ شمسی"
                  disabled={isSaving}
                />
                <SurveyTimeInput
                  value={startsTime}
                  onChange={setStartsTime}
                  label="شروع"
                  disabled={isSaving}
                />
              </div>
            </div>
            <div className="space-y-1">
              <label htmlFor="survey-ends" className="block text-sm text-foreground">
                زمان پایان (اختیاری)
              </label>
              <div className={styles.dateTimeField}>
                <JalaliDateInput
                  id="survey-ends"
                  value={endsAt.split('T')[0]}
                  onChange={(event) => setEndsAt(event.target.value)}
                  showTodayShortcut
                  placeholder="تاریخ شمسی"
                  disabled={isSaving}
                />
                <SurveyTimeInput
                  value={endsTime}
                  onChange={setEndsTime}
                  label="پایان"
                  disabled={isSaving}
                />
              </div>
            </div>
          </div>

          <div className={styles.privacy}>
            <label className={styles.privacyTile}>
              <input
                type="checkbox"
                checked={isAnonymous}
                onChange={(event) => setIsAnonymous(event.target.checked)}
                className="mt-0.5 h-4 w-4 accent-primary"
              />
              <span>
                نظر‌سنجی بی‌نام
                <span className="mt-1 block text-xs text-muted-foreground">
                  هویت پاسخ‌دهندگان برای مشاهده‌کنندگان نتایج نمایش داده نمی‌شود.
                </span>
              </span>
            </label>
            <div className={styles.privacyTile}>
              <CheckCircle2 size={18} className={styles.greenIcon} aria-hidden="true" />
              <div>
                <strong>یک پاسخ برای هر حساب</strong>
                <p>هر کاربر فقط یک‌بار می‌تواند پاسخ خود را ثبت کند.</p>
              </div>
            </div>
            <div className={styles.privacyTile}>
              <ShieldCheck size={18} className={styles.blueIcon} aria-hidden="true" />
              <div>
                <strong>دسترسی کنترل‌شده</strong>
                <p>مشاهدهٔ نتایج به مجوز مستقل نیاز دارد.</p>
              </div>
            </div>
          </div>
        </section>

        <section className={styles.questions}>
          <div className="flex items-center justify-between gap-3">
            <div className={styles.questionsTitle}>
              <h2>پرسش‌های نظرسنجی</h2>
              <span className={styles.badge}>
                {questions.length.toLocaleString('fa-IR')} پرسش فعال
              </span>
            </div>
            <button
              type="button"
              onClick={() => addQuestion()}
              disabled={questions.length >= MAX_QUESTIONS_PER_SURVEY}
              data-testid="survey-add-question"
              className="inline-flex items-center gap-2 rounded-xl border border-border px-3 py-1.5 text-sm text-foreground transition hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              افزودن پرسش
            </button>
          </div>

          {questions.map((question, index) => (
            <fieldset
              key={question.key}
              className={`core-card ${styles.questionCard}`}
              data-active={
                activeQuestion === question.key || (activeQuestion === null && index === 0)
              }
            >
              <legend className="sr-only">پرسش {(index + 1).toLocaleString('fa-IR')}</legend>
              <div className={styles.questionHeader}>
                <button
                  type="button"
                  className={styles.questionToggle}
                  aria-expanded={
                    activeQuestion === question.key || (activeQuestion === null && index === 0)
                  }
                  aria-controls={`question-body-${question.key}`}
                  onClick={() =>
                    setActiveQuestion(
                      activeQuestion === question.key || (activeQuestion === null && index === 0)
                        ? ''
                        : question.key
                    )
                  }
                >
                  <ListChecks size={16} aria-hidden="true" />
                  <span className={styles.badge}>پرسش {(index + 1).toLocaleString('fa-IR')}</span>
                  <span className={styles.questionSummary}>
                    {question.text || 'متن پرسش را وارد کنید'}
                    <small>
                      {surveyQuestionTypeLabel(question.type)} ·{' '}
                      {question.isRequired ? 'پاسخ الزامی' : 'پاسخ اختیاری'}
                    </small>
                  </span>
                </button>
                <div className={styles.questionActions}>
                  <button
                    type="button"
                    onClick={() => duplicateQuestion(question)}
                    disabled={questions.length >= MAX_QUESTIONS_PER_SURVEY}
                    aria-label="تکثیر پرسش"
                  >
                    <Copy size={15} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    onClick={() => moveQuestion(index, -1)}
                    disabled={index === 0}
                    aria-label="انتقال به بالا"
                    className="rounded-xl border border-border px-2 py-1 text-xs text-foreground transition hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <ChevronUp size={16} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    onClick={() => moveQuestion(index, 1)}
                    disabled={index === questions.length - 1}
                    aria-label="انتقال به پایین"
                    className="rounded-xl border border-border px-2 py-1 text-xs text-foreground transition hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <ChevronDown size={16} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    onClick={() => removeQuestion(question.key)}
                    disabled={questions.length <= 1}
                    aria-label="حذف پرسش"
                    className="inline-flex items-center gap-1 rounded-xl border border-destructive/40 px-2 py-1 text-xs text-destructive transition hover:bg-destructive/10 disabled:cursor-not-allowed disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    حذف
                  </button>
                </div>
              </div>
              <div
                id={`question-body-${question.key}`}
                hidden={
                  !(activeQuestion === question.key || (activeQuestion === null && index === 0))
                }
                className={styles.questionBody}
              >
                <div className="grid gap-3 sm:grid-cols-[1fr_12rem]">
                  <div className="space-y-1">
                    <label
                      htmlFor={`q-text-${question.key}`}
                      className="block text-xs text-muted-foreground"
                    >
                      متن پرسش
                    </label>
                    <input
                      id={`q-text-${question.key}`}
                      type="text"
                      value={question.text}
                      onChange={(event) =>
                        patchQuestion(question.key, { text: event.target.value })
                      }
                      maxLength={MAX_QUESTION_TEXT}
                      className="w-full rounded-xl border border-border bg-background px-3 py-2 text-sm text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    />
                  </div>

                  <div className="space-y-1">
                    <label
                      htmlFor={`q-type-${question.key}`}
                      className="block text-xs text-muted-foreground"
                    >
                      نوع پرسش
                    </label>
                    <select
                      id={`q-type-${question.key}`}
                      value={question.type}
                      onChange={(event) =>
                        patchQuestion(question.key, {
                          type: event.target.value as SurveyQuestionType,
                          // Leaving MULTIPLE_CHOICE drops the cap so a stale value cannot
                          // be sent for a type that has no such concept.
                          maxSelections: '',
                        })
                      }
                      className="w-full rounded-xl border border-border bg-background px-3 py-2 text-sm text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      {QUESTION_TYPES.map((type) => (
                        <option key={type} value={type}>
                          {surveyQuestionTypeLabel(type)}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <label className="flex cursor-pointer items-center gap-2 text-sm text-foreground">
                  <input
                    type="checkbox"
                    checked={question.isRequired}
                    onChange={(event) =>
                      patchQuestion(question.key, { isRequired: event.target.checked })
                    }
                    className="h-4 w-4 accent-primary"
                  />
                  پاسخ الزامی است
                </label>

                {isChoice(question.type) && (
                  <div className="space-y-2">
                    <p className="text-xs text-muted-foreground">گزینه‌ها</p>

                    {question.options.map((option) => (
                      <div key={option.key} className="flex items-center gap-2">
                        <input
                          type="text"
                          value={option.label}
                          onChange={(event) =>
                            patchOption(question.key, option.key, event.target.value)
                          }
                          maxLength={MAX_OPTION_LABEL}
                          aria-label="عنوان گزینه"
                          className="w-full rounded-xl border border-border bg-background px-3 py-2 text-sm text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        />
                        <button
                          type="button"
                          onClick={() => removeOption(question.key, option.key)}
                          disabled={question.options.length <= 2}
                          aria-label="حذف گزینه"
                          className="rounded-xl border border-border p-2 text-muted-foreground transition hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          <Trash2 className="h-4 w-4" aria-hidden="true" />
                        </button>
                      </div>
                    ))}

                    <button
                      type="button"
                      onClick={() => addOption(question.key)}
                      disabled={question.options.length >= MAX_OPTIONS_PER_QUESTION}
                      className="inline-flex items-center gap-2 rounded-xl border border-border px-3 py-1.5 text-xs text-foreground transition hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                      افزودن گزینه
                    </button>

                    {question.type === 'MULTIPLE_CHOICE' && (
                      <div className="space-y-1">
                        <label
                          htmlFor={`q-max-${question.key}`}
                          className="block text-xs text-muted-foreground"
                        >
                          حداکثر انتخاب (خالی = بدون محدودیت)
                        </label>
                        <input
                          id={`q-max-${question.key}`}
                          type="number"
                          min={1}
                          max={question.options.length}
                          value={question.maxSelections}
                          onChange={(event) =>
                            patchQuestion(question.key, { maxSelections: event.target.value })
                          }
                          className="w-32 rounded-xl border border-border bg-background px-3 py-2 text-sm text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        />
                      </div>
                    )}
                  </div>
                )}

                {question.type === 'RATING' && (
                  <div className={styles.ratingPreview}>
                    <div>
                      {[1, 2, 3, 4, 5].map((value) => (
                        <span key={value}>
                          <Star size={18} aria-hidden="true" />
                          {value.toLocaleString('fa-IR')}
                        </span>
                      ))}
                    </div>
                    <p>مقیاس امتیاز از ۱ تا ۵ ثابت است و در سرور اعتبار‌سنجی می‌شود.</p>
                  </div>
                )}
                {question.type === 'TEXT' && (
                  <div className={styles.textExample}>
                    پاسخ متنی شرکت‌کننده در این قسمت ثبت می‌شود.
                  </div>
                )}
              </div>
            </fieldset>
          ))}
          <div className={styles.addPanel}>
            <span className={styles.addIcon}>
              <Plus size={22} aria-hidden="true" />
            </span>
            <h3>افزودن پرسش جدید به پرسشنامه</h3>
            <p>نوع پرسش بعدی را انتخاب کنید.</p>
            <div>
              {QUESTION_TYPES.map((type) => (
                <button
                  key={type}
                  type="button"
                  disabled={questions.length >= MAX_QUESTIONS_PER_SURVEY}
                  onClick={() => addQuestion(type)}
                >
                  <span className={styles.blueDot} />
                  {surveyQuestionTypeLabel(type)}
                </button>
              ))}
            </div>
          </div>
        </section>
      </fieldset>

      {formError && (
        <p role="alert" className="text-sm text-destructive">
          {formError}
        </p>
      )}

      <div className={`core-card ${styles.footer}`}>
        <div className={styles.saveState}>
          <span className={styles.greenDot} />
          <strong>{isSaving ? 'در حال ذخیره…' : 'وضعیت: پیش‌نویس'}</strong>
          <span>{savedDraftId ? 'پیش‌نویس ثبت شده است' : 'هنوز ذخیره نشده است'}</span>
        </div>
        <div className={styles.actions}>
          <button
            type="submit"
            disabled={isSaving}
            data-testid="survey-save"
            className="rounded-xl bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <Save size={15} aria-hidden="true" />
            {isSaving ? 'در حال ذخیره…' : isEdit ? 'ذخیره تغییرات' : 'ذخیره پیش‌نویس'}
          </button>
          <Link
            href={isEdit ? `/home/surveys/${surveyId}` : '/home/surveys'}
            className="rounded-xl border border-border px-4 py-2 text-sm text-foreground transition hover:bg-muted focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            انصراف
          </Link>
          <button
            type="submit"
            data-intent="publish"
            disabled={isSaving}
            className={styles.primary}
          >
            ذخیره و انتشار نظرسنجی
            <ArrowLeft size={16} aria-hidden="true" />
          </button>
        </div>
      </div>
      {savedDraftId && formError && (
        <Link className={styles.recoveryLink} href={`/home/surveys/${savedDraftId}`}>
          مشاهدهٔ پیش‌نویس ذخیره‌شده
        </Link>
      )}
      <Dialog.Root open={previewOpen} onOpenChange={setPreviewOpen}>
        <Dialog.Portal>
          <Dialog.Overlay className={styles.overlay} />
          <Dialog.Content className={styles.preview} dir="rtl">
            <div className={styles.previewHeading}>
              <div>
                <Dialog.Title>پیش‌نمایش فرم</Dialog.Title>
                <Dialog.Description>
                  این پیش‌نمایش از اطلاعات فعلی فرم ساخته شده است؛ پاسخ‌ها ذخیره یا ارسال نمی‌شوند.
                </Dialog.Description>
              </div>
              <Dialog.Close aria-label="بستن پیش‌نمایش">
                <X size={20} aria-hidden="true" />
              </Dialog.Close>
            </div>
            <h2>{title || 'نظرسنجی بدون عنوان'}</h2>
            <p className={styles.previewDescription}>{description}</p>
            {questions.map((question, index) => (
              <fieldset className={styles.previewQuestion} key={question.key}>
                <legend>
                  {(index + 1).toLocaleString('fa-IR')}. {question.text || 'پرسش بدون عنوان'}
                  {question.isRequired && <span className={styles.required}> *</span>}
                </legend>
                {isChoice(question.type) &&
                  question.options.map((option, optionIndex) => (
                    <label key={option.key}>
                      <input
                        type={question.type === 'SINGLE_CHOICE' ? 'radio' : 'checkbox'}
                        name={`preview-${question.key}`}
                        checked={
                          question.type === 'SINGLE_CHOICE'
                            ? previewAnswers[question.key] === option.key
                            : (Array.isArray(previewAnswers[question.key]) &&
                                previewAnswers[question.key].includes(option.key)) ||
                              false
                        }
                        onChange={(event) =>
                          setPreviewAnswers((prev) => {
                            const selected = Array.isArray(prev[question.key])
                              ? (prev[question.key] as string[])
                              : [];
                            return {
                              ...prev,
                              [question.key]:
                                question.type === 'SINGLE_CHOICE'
                                  ? option.key
                                  : event.target.checked
                                    ? [...selected, option.key]
                                    : selected.filter((key) => key !== option.key),
                            };
                          })
                        }
                      />
                      {option.label || `گزینهٔ ${(optionIndex + 1).toLocaleString('fa-IR')}`}
                    </label>
                  ))}
                {question.type === 'TEXT' && (
                  <textarea
                    aria-label={`پاسخ پیش‌نمایش ${index + 1}`}
                    value={String(previewAnswers[question.key] ?? '')}
                    onChange={(event) =>
                      setPreviewAnswers((prev) => ({ ...prev, [question.key]: event.target.value }))
                    }
                    placeholder="پاسخ خود را بنویسید…"
                  />
                )}
                {question.type === 'RATING' && (
                  <div className={styles.previewRating}>
                    {[1, 2, 3, 4, 5].map((value) => (
                      <label key={value}>
                        <input
                          type="radio"
                          name={`preview-${question.key}`}
                          checked={previewAnswers[question.key] === String(value)}
                          onChange={() =>
                            setPreviewAnswers((prev) => ({
                              ...prev,
                              [question.key]: String(value),
                            }))
                          }
                        />
                        <Star size={16} aria-hidden="true" />
                        {value.toLocaleString('fa-IR')}
                      </label>
                    ))}
                  </div>
                )}
              </fieldset>
            ))}
            <Dialog.Close className={styles.previewClose}>بازگشت به ویرایش</Dialog.Close>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </form>
  );
}
