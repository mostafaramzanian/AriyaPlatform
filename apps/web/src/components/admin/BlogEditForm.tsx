'use client';

import * as React from 'react';
import Link from 'next/link';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Alert } from '@/components/ui/alert';
import { CoreForbidden } from '@/components/core/CoreStates';
import { useRealtimeVersion } from '@/components/providers/RealtimeProvider';
import { FeaturedImagePicker } from './FeaturedImagePicker';
import {
  BlogContentEditor,
  BlogEditorShell,
  BlogExcerptCard,
  BlogSeoPanel,
  BlogTaxonomyPanel,
  BlogTitleCard,
  EditorActionButton,
  useBlogTaxonomy,
} from './BlogEditorParts';
import { Eye, Save } from 'lucide-react';
import {
  AdminBlogPost,
  BLOG_STATUS_LABELS,
  CmsApiError,
  archivePost,
  canArchive,
  canPublish,
  canSchedule,
  canSendToReview,
  deletePost,
  formatAdminDate,
  getAdminPost,
  omitEmpty,
  publishPost,
  restorePost,
  schedulePost,
  updatePost,
} from '@/lib/cms-api';

/**
 * Editable fields are the ones BlogService.updatePost() actually applies:
 * title, slug, content, excerpt, SEO metadata and taxonomy. The SEO title is
 * additionally reused by publishPost(), which requires one before publishing.
 *
 * `expectedUpdatedAt` is sent from the loaded record, so the existing backend
 * optimistic lock (409 CONFLICT in assertOptimisticLock) protects against
 * silently overwriting newer server state.
 *
 * Workflow actions are gated by the real backend state machine
 * (BlogService.isValidTransition), mirrored in `canPublish`/`canSchedule`/
 * `canArchive`/`canSendToReview`:
 *   DRAFT     → REVIEW      (PATCH /blog/:id, no dedicated endpoint exists)
 *   REVIEW    → SCHEDULED   (POST /blog/:id/schedule)
 *   REVIEW    → PUBLISHED   (POST /blog/:id/publish)
 *   SCHEDULED → PUBLISHED   (POST /blog/:id/publish)
 *   PUBLISHED → ARCHIVED    (POST /blog/:id/archive)
 * DRAFT → PUBLISHED is rejected by the backend, so no Publish control is
 * rendered for a draft.
 */
type WorkflowAction = 'review' | 'publish' | 'schedule' | 'archive' | 'delete' | 'restore';

function sameIds(left: string[], right: string[]): boolean {
  return left.length === right.length && [...left].sort().join(',') === [...right].sort().join(',');
}

/** Explains which transitions the backend accepts from the current status. */
function workflowHint(status: string): string {
  switch (status) {
    case 'DRAFT':
      return 'پیش‌نویس ابتدا باید برای باز‌بینی ارسال شود؛ انتشار مستقیم پیش‌نویس در سرور مجاز نیست.';
    case 'REVIEW':
      return 'این مطلب آماده انتشار یا زمان‌بندی است.';
    case 'SCHEDULED':
      return 'مطلب زمان‌بندی شده است و می‌توانید آن را همین حالا منتشر یا زمان آن را تغییر دهید.';
    case 'PUBLISHED':
      return 'مطلب منتشر شده است؛ تنها گذار مجاز، بایگانی است.';
    case 'ARCHIVED':
      return 'مطلب بایگانی شده است.';
    default:
      return 'گذار مجاز دیگری برای این وضعیت وجود ندارد.';
  }
}

export function BlogEditForm({ id }: { id: string }) {
  const [post, setPost] = React.useState<AdminBlogPost | null>(null);
  const [values, setValues] = React.useState({ title: '', slug: '', content: '', excerpt: '' });
  const [featuredImageId, setFeaturedImageId] = React.useState<string | null>(null);
  const [metaTitle, setMetaTitle] = React.useState('');
  const [seo, setSeo] = React.useState({ metaDescription: '', canonicalUrl: '' });
  const [categories, setCategories] = React.useState<string[]>([]);
  const [tags, setTags] = React.useState<string[]>([]);
  const taxonomy = useBlogTaxonomy();
  const [scheduledAt, setScheduledAt] = React.useState('');
  const [isLoading, setIsLoading] = React.useState(true);
  // Shared-data invalidation: another editor's `cms.changed` frame re-reads
  // this post through the authorized endpoint.
  const sharedVersion = useRealtimeVersion('shared');
  const [isSubmitting, setIsSubmitting] = React.useState(false);
  const [loadError, setLoadError] = React.useState<CmsApiError | null>(null);
  const [saveError, setSaveError] = React.useState<CmsApiError | null>(null);
  const [isSaved, setIsSaved] = React.useState(false);
  const [pendingAction, setPendingAction] = React.useState<WorkflowAction | null>(null);
  const [actionError, setActionError] = React.useState<CmsApiError | null>(null);
  const [actionNotice, setActionNotice] = React.useState<string | null>(null);
  // Archive sets `deletedAt` as well as `status = ARCHIVED`, and delete is a
  // soft delete: in both cases GET /blog/admin/:id starts returning 404, so the
  // form is replaced by a short-lived restore panel.
  const [removed, setRemoved] = React.useState<'archived' | 'deleted' | null>(null);

  // Declared BEFORE `applyPost` because that callback writes it: a function defined above a
  // `const` binding it reads is a temporal-dead-zone access the compiler rightly refuses
  // (`react-hooks/immutability`), even though the callback only ever runs after the binding is
  // initialised.
  const [externalUpdate, setExternalUpdate] = React.useState(false);

  const applyPost = React.useCallback((loaded: AdminBlogPost) => {
    setPost(loaded);
    setValues({
      title: loaded.title ?? '',
      slug: loaded.slug ?? '',
      content: loaded.content ?? '',
      excerpt: loaded.excerpt ?? '',
    });
    setFeaturedImageId(loaded.featuredImageId ?? null);
    setMetaTitle(loaded.seoMetadata?.metaTitle ?? '');
    setSeo({
      metaDescription: loaded.seoMetadata?.metaDescription ?? '',
      canonicalUrl: loaded.seoMetadata?.canonicalUrl ?? '',
    });
    setCategories((loaded.categories ?? []).map((item) => item.categoryId));
    setTags((loaded.tags ?? []).map((item) => item.tagId));
    setExternalUpdate(false);
  }, []);

  /**
   * Dirty-guard: a `shared` bump refetches the post, but overwriting an
   * in-progress edit silently is data loss. While the form differs from the
   * last applied post we keep the local draft and surface an explicit notice
   * instead of calling `applyPost`.
   */
  // The dirty guard is read by the LOAD handler below when a `shared` bump refetches the post,
  // so it must see the draft as it stands at RESOLUTION time — hence a ref rather than a
  // closure over `values`, which would be frozen at effect-creation time and would re-create
  // the effect on every keystroke. Written AFTER COMMIT rather than during render: a
  // render-time ref write is what `react-hooks/refs` forbids, and under concurrent rendering it
  // can publish a value from a render that never commits.
  const dirtyRef = React.useRef(false);
  const dirty =
    post !== null &&
    (values.title !== (post.title ?? '') ||
      values.slug !== (post.slug ?? '') ||
      values.content !== (post.content ?? '') ||
      values.excerpt !== (post.excerpt ?? '') ||
      featuredImageId !== (post.featuredImageId ?? null) ||
      metaTitle !== (post.seoMetadata?.metaTitle ?? '') ||
      seo.metaDescription !== (post.seoMetadata?.metaDescription ?? '') ||
      seo.canonicalUrl !== (post.seoMetadata?.canonicalUrl ?? '') ||
      !sameIds(
        categories,
        (post.categories ?? []).map((item) => item.categoryId)
      ) ||
      !sameIds(
        tags,
        (post.tags ?? []).map((item) => item.tagId)
      ));
  React.useEffect(() => {
    dirtyRef.current = dirty;
  });

  // Loading/error re-arm for record changes lives here — synchronously during
  // render, guarded by the previous id — never in the effect body
  // (`react-hooks/set-state-in-effect`): the effect below only settles. The
  // initial `useState` values already arm the first load (isLoading: true).
  const [prevId, setPrevId] = React.useState(id);
  if (prevId !== id) {
    setPrevId(id);
    setIsLoading(true);
    setLoadError(null);
  }

  React.useEffect(() => {
    let cancelled = false;

    getAdminPost(id)
      .then((loaded) => {
        if (cancelled) return;
        if (dirtyRef.current) {
          setExternalUpdate(true);
          return;
        }
        applyPost(loaded);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setLoadError(
          err instanceof CmsApiError
            ? err
            : new CmsApiError(0, 'UNKNOWN', 'بار‌گذاری مطلب ناموفق بود.')
        );
      })
      .finally(() => {
        if (!cancelled) setIsLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [id, applyPost, sharedVersion]);

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaveError(null);
    setIsSaved(false);
    setIsSubmitting(true);
    const persistedCategories = (post?.categories ?? []).map((item) => item.categoryId);
    const persistedTags = (post?.tags ?? []).map((item) => item.tagId);
    const categoriesChanged = !sameIds(categories, persistedCategories);
    const tagsChanged = !sameIds(tags, persistedTags);
    try {
      const updated = await updatePost(
        id,
        omitEmpty({
          title: values.title,
          slug: values.slug,
          content: values.content,
          excerpt: values.excerpt,
          metaTitle,
          metaDescription: seo.metaDescription,
          canonicalUrl: seo.canonicalUrl,
          categories: categoriesChanged ? categories : undefined,
          tags: tagsChanged ? tags : undefined,
          featuredImageId: featuredImageId ?? null,
          expectedUpdatedAt: post?.updatedAt ?? undefined,
        })
      );
      // Re-read the authoritative record so the next save carries a fresh
      // expectedUpdatedAt instead of the now-stale one.
      const fresh = await getAdminPost(updated.id ?? id).catch(() => updated);
      applyPost(fresh);
      setIsSaved(true);
    } catch (err) {
      setSaveError(
        err instanceof CmsApiError
          ? err
          : new CmsApiError(0, 'UNKNOWN', 'به‌روزرسانی مطلب ناموفق بود.')
      );
    } finally {
      setIsSubmitting(false);
    }
  }

  async function reloadFromServer() {
    setSaveError(null);
    setActionError(null);
    setIsLoading(true);
    try {
      applyPost(await getAdminPost(id));
    } catch (err) {
      setLoadError(
        err instanceof CmsApiError
          ? err
          : new CmsApiError(0, 'UNKNOWN', 'بار‌گذاری مطلب ناموفق بود.')
      );
    } finally {
      setIsLoading(false);
    }
  }

  /**
   * Every workflow call runs through here so a 401/403/404/409/400 from the
   * server is surfaced instead of being swallowed: the frontend has no
   * permission metadata, so authorization is only ever decided by the API.
   */
  async function runAction(
    action: WorkflowAction,
    call: () => Promise<unknown>,
    options: { notice: string; refresh: boolean; removes?: 'archived' | 'deleted' }
  ) {
    setActionError(null);
    setActionNotice(null);
    setIsSaved(false);
    setPendingAction(action);
    try {
      await call();
      setActionNotice(options.notice);
      if (options.removes) {
        setRemoved(options.removes);
      } else if (options.refresh) {
        applyPost(await getAdminPost(id));
      }
    } catch (err) {
      setActionError(
        err instanceof CmsApiError
          ? err
          : new CmsApiError(0, 'UNKNOWN', 'انجام این عملیات ناموفق بود.')
      );
    } finally {
      setPendingAction(null);
    }
  }

  function handleSendToReview() {
    return runAction(
      'review',
      () =>
        updatePost(id, {
          status: 'REVIEW',
          expectedUpdatedAt: post?.updatedAt ?? undefined,
        }),
      { notice: 'مطلب برای باز‌بینی ارسال شد.', refresh: true }
    );
  }

  function handlePublish() {
    // publishPost() rejects the request when neither the stored SEO title nor
    // dto.metaTitle exists, so the local value is sent when the post has none.
    const payload = omitEmpty({
      metaTitle: post?.seoMetadata?.metaTitle ? undefined : metaTitle,
      expectedUpdatedAt: post?.updatedAt ?? undefined,
    });
    return runAction('publish', () => publishPost(id, payload), {
      notice: 'مطلب منتشر شد.',
      refresh: true,
    });
  }

  function handleSchedule() {
    // `datetime-local` yields a local wall-clock string; the DTO requires an
    // ISO-8601 instant strictly in the future.
    const parsed = new Date(scheduledAt);
    if (!scheduledAt || Number.isNaN(parsed.getTime())) {
      setActionNotice(null);
      setActionError(new CmsApiError(0, 'INVALID_INPUT', 'زمان انتشار را مشخص کنید.'));
      return Promise.resolve();
    }
    if (parsed.getTime() <= Date.now()) {
      setActionNotice(null);
      setActionError(new CmsApiError(0, 'INVALID_INPUT', 'زمان انتشار باید در آینده باشد.'));
      return Promise.resolve();
    }
    return runAction('schedule', () => schedulePost(id, { scheduledAt: parsed.toISOString() }), {
      notice: 'زمان انتشار ثبت شد.',
      refresh: true,
    });
  }

  function handleArchive() {
    if (!window.confirm('این مطلب بایگانی شود؟ پس از بایگانی از سایت حذف می‌شود.')) return;
    // BlogRepository.archive() also stamps `deletedAt`, so the record is no
    // longer readable through GET /blog/admin/:id afterwards.
    void runAction('archive', () => archivePost(id), {
      notice: 'مطلب بایگانی شد.',
      refresh: false,
      removes: 'archived',
    });
  }

  function handleDelete() {
    if (!window.confirm('این مطلب حذف شود؟ حذف قابل بازگردانی است.')) return;
    void runAction('delete', () => deletePost(id), {
      notice: 'مطلب حذف شد.',
      refresh: false,
      removes: 'deleted',
    });
  }

  async function handleRestore() {
    setActionError(null);
    setActionNotice(null);
    setPendingAction('restore');
    try {
      await restorePost(id);
      // restore() only clears `deletedAt`; the status is whatever it was before,
      // so the authoritative record is re-read rather than assumed.
      applyPost(await getAdminPost(id));
      setRemoved(null);
      setActionNotice('مطلب بازگردانی شد.');
    } catch (err) {
      setActionError(
        err instanceof CmsApiError
          ? err
          : new CmsApiError(0, 'UNKNOWN', 'بازگردانی مطلب ناموفق بود.')
      );
    } finally {
      setPendingAction(null);
    }
  }

  if (isLoading) {
    return (
      <div className="card-panel p-8 text-center" role="status" aria-live="polite">
        <p className="text-sm text-muted-foreground">در حال بار‌گذاری مطلب...</p>
      </div>
    );
  }

  if (loadError) {
    // A 403 replaces the WHOLE form surface (no access → no partial UI).
    if (loadError.status === 403) {
      return <CoreForbidden message={loadError.message} />;
    }
    const message =
      loadError.status === 404 ? 'این مطلب یافت نشد یا حذف شده است.' : loadError.message;
    return (
      <div className="space-y-4">
        <Alert type="error" message={message} />
        <Link href="/home/blog" className="btn-secondary inline-flex">
          بازگشت به فهرست
        </Link>
      </div>
    );
  }

  // Archive and delete both stamp `deletedAt`, after which GET /blog/admin/:id
  // returns 404 — the record is only reachable through POST /blog/:id/restore.
  if (removed) {
    return (
      <div className="space-y-4">
        <Alert
          type="success"
          message={removed === 'archived' ? 'مطلب بایگانی شد.' : 'مطلب حذف شد.'}
        />
        {actionError && (
          <Alert
            type={actionError.status === 403 ? 'warning' : 'error'}
            message={actionError.message}
          />
        )}
        <div className="card-panel space-y-3 p-4 text-sm">
          <p className="text-muted-foreground">
            این مطلب دیگر در فهرست مدیریت و در سایت نمایش داده نمی‌شود. در صورت نیاز می‌توانید آن را
            بازگردانی کنید.
          </p>
          <div className="flex items-center gap-3">
            <Button type="button" onClick={handleRestore} disabled={pendingAction !== null}>
              {pendingAction === 'restore' ? 'در حال بازگردانی...' : 'بازگردانی مطلب'}
            </Button>
            <Link href="/home/blog" className="btn-secondary">
              بازگشت به فهرست
            </Link>
          </div>
        </div>
      </div>
    );
  }

  if (!post) return null;

  return (
    <form onSubmit={handleSubmit}>
      <BlogEditorShell
        eyebrow="ویرایش مطلب"
        title={post.title || 'ویرایش مطلب'}
        statusLabel={BLOG_STATUS_LABELS[post.status] ?? post.status}
        description={`آخرین به‌روزرسانی: ${formatAdminDate(post.updatedAt)} · تاریخ انتشار: ${formatAdminDate(post.publishedAt)}`}
        actions={
          <>
            <Link
              href="/home/blog"
              className="inline-flex h-10 items-center justify-center rounded-xl border border-transparent px-4 text-xs font-medium text-muted-foreground transition-colors hover:border-destructive/20 hover:bg-destructive/10 hover:text-destructive sm:text-sm"
            >
              انصراف
            </Link>
            <EditorActionButton
              type="button"
              onClick={() => {
                document.querySelector<HTMLButtonElement>('[data-editor-mode="preview"]')?.click();
                document
                  .getElementById('content')
                  ?.scrollIntoView({ behavior: 'smooth', block: 'center' });
              }}
            >
              <Eye className="ml-1.5 h-4 w-4" aria-hidden="true" />
              پیش‌نمایش زنده
            </EditorActionButton>
            <EditorActionButton type="submit" primary disabled={isSubmitting}>
              <Save className="ml-1.5 h-4 w-4" aria-hidden="true" />
              {isSubmitting ? 'در حال ذخیره...' : 'ذخیره تغییرات'}
            </EditorActionButton>
          </>
        }
        main={
          <>
            {isSaved && <Alert type="success" message="تغییرات ذخیره شد." />}

            {externalUpdate && (
              <Alert
                type="warning"
                message="این مطلب در session دیگری به‌روزرسانی شده است؛ تغییرات ذخیره‌نشدهٔ شما حفظ شده‌اند. برای مشاهدهٔ نسخهٔ جدید، ابتدا ویرایش خود را ذخیره یا لغو کنید."
              />
            )}

            {actionNotice && <Alert type="success" message={actionNotice} />}

            {actionError && (
              <Alert
                type={actionError.status === 403 ? 'warning' : 'error'}
                message={actionError.message}
              />
            )}

            {saveError && (
              <Alert
                type={saveError.status === 403 ? 'warning' : 'error'}
                message={saveError.message}
              />
            )}

            {saveError?.status === 409 && (
              <div className="core-card space-y-3 p-4 text-sm">
                <p className="text-muted-foreground">
                  برای جلو‌گیری از باز‌نویسی تغییرات دیگران، ابتدا نسخه جدید سرور را بار‌گذاری کنید.
                </p>
                <Button type="button" onClick={reloadFromServer} disabled={isSubmitting}>
                  بار‌گذاری نسخه جدید
                </Button>
              </div>
            )}

            {saveError?.details && saveError.details.length > 0 && (
              <ul className="core-card space-y-1 p-4 text-sm text-destructive">
                {saveError.details.map((detail, index) => (
                  <li key={`${detail.property ?? 'field'}-${index}`}>
                    {detail.property}: {Object.values(detail.constraints ?? {}).join('، ')}
                  </li>
                ))}
              </ul>
            )}

            <BlogTitleCard
              title={values.title}
              slug={values.slug}
              onTitleChange={(value) => {
                setIsSaved(false);
                setValues((prev) => ({ ...prev, title: value }));
              }}
              onSlugChange={(value) => {
                setIsSaved(false);
                setValues((prev) => ({ ...prev, slug: value }));
              }}
              disabled={isSubmitting || pendingAction !== null}
            />
            <BlogContentEditor
              value={values.content}
              onChange={(value) => {
                setIsSaved(false);
                setValues((prev) => ({ ...prev, content: value }));
              }}
              disabled={isSubmitting || pendingAction !== null}
            />
            <BlogExcerptCard
              value={values.excerpt}
              onChange={(value) => {
                setIsSaved(false);
                setValues((prev) => ({ ...prev, excerpt: value }));
              }}
              disabled={isSubmitting || pendingAction !== null}
            />
          </>
        }
        sidebar={
          <>
            <section className="core-card space-y-4 p-5" aria-labelledby="workflow-heading">
              <h2 id="workflow-heading" className="text-sm font-semibold text-foreground">
                گردش کار انتشار
              </h2>
              <p className="text-xs text-muted-foreground">{workflowHint(post.status)}</p>
              {canSchedule(post.status) && (
                <Input
                  label="زمان انتشار"
                  name="scheduledAt"
                  id="scheduledAt"
                  type="datetime-local"
                  value={scheduledAt}
                  onChange={(event) => setScheduledAt(event.target.value)}
                  disabled={pendingAction !== null}
                />
              )}
              <div className="flex flex-wrap items-center gap-2">
                {canSendToReview(post.status) && (
                  <Button
                    type="button"
                    onClick={handleSendToReview}
                    disabled={pendingAction !== null}
                  >
                    {pendingAction === 'review' ? 'در حال ارسال...' : 'ارسال برای باز‌بینی'}
                  </Button>
                )}
                {canPublish(post.status) && (
                  <Button type="button" onClick={handlePublish} disabled={pendingAction !== null}>
                    {pendingAction === 'publish' ? 'در حال انتشار...' : 'انتشار'}
                  </Button>
                )}
                {canSchedule(post.status) && (
                  <Button type="button" onClick={handleSchedule} disabled={pendingAction !== null}>
                    {pendingAction === 'schedule' ? 'در حال زمان‌بندی...' : 'زمان‌بندی انتشار'}
                  </Button>
                )}
                {canArchive(post.status) && (
                  <Button
                    type="button"
                    onClick={handleArchive}
                    disabled={pendingAction !== null}
                    className="bg-warning text-warning-foreground hover:bg-warning/90"
                  >
                    {pendingAction === 'archive' ? 'در حال بایگانی...' : 'بایگانی'}
                  </Button>
                )}
                <Button
                  type="button"
                  onClick={handleDelete}
                  disabled={pendingAction !== null}
                  className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
                >
                  {pendingAction === 'delete' ? 'در حال حذف...' : 'حذف'}
                </Button>
              </div>
            </section>
            <section className="core-card p-5">
              <h2 className="mb-4 text-sm font-semibold text-foreground">تصویر شاخص</h2>
              <FeaturedImagePicker
                value={featuredImageId}
                onChange={setFeaturedImageId}
                label="تصویر شاخص مطلب"
              />
            </section>
            <BlogSeoPanel
              values={{
                metaTitle,
                metaDescription: seo.metaDescription,
                canonicalUrl: seo.canonicalUrl,
              }}
              onChange={(name, value) => {
                setIsSaved(false);
                if (name === 'metaTitle') setMetaTitle(value);
                else setSeo((prev) => ({ ...prev, [name]: value }));
              }}
              slug={values.slug}
              disabled={isSubmitting || pendingAction !== null}
            />
            {taxonomy.error && <Alert type="warning" message={taxonomy.error.message} />}
            <BlogTaxonomyPanel
              categories={taxonomy.categories}
              tags={taxonomy.tags}
              selectedCategories={categories}
              selectedTags={tags}
              onCategoriesChange={setCategories}
              onTagsChange={setTags}
              disabled={isSubmitting || pendingAction !== null || taxonomy.isLoading}
            />
          </>
        }
      />
    </form>
  );
}
