'use client';

import * as React from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Check, Eye, Save } from 'lucide-react';
import { Alert } from '@/components/ui/alert';
import { CmsApiError, createPost, omitEmpty } from '@/lib/cms-api';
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

/**
 * Fields map 1:1 onto CreateBlogDto. Only what the DTO accepts is sent:
 * required title (5..200) + content (min 20), optional slug/excerpt/SEO,
 * taxonomy UUID arrays, and featuredImageId. Status is not sent — the backend
 * always creates DRAFT.
 */
export function BlogCreateForm() {
  const router = useRouter();
  const [values, setValues] = React.useState({
    title: '',
    slug: '',
    content: '',
    excerpt: '',
    metaTitle: '',
    metaDescription: '',
    canonicalUrl: '',
  });
  const [categories, setCategories] = React.useState<string[]>([]);
  const [tags, setTags] = React.useState<string[]>([]);
  const [isSubmitting, setIsSubmitting] = React.useState(false);
  const [error, setError] = React.useState<CmsApiError | null>(null);
  const [featuredImageId, setFeaturedImageId] = React.useState<string | null>(null);
  const taxonomy = useBlogTaxonomy();

  function setField(name: string, value: string) {
    setValues((prev) => ({ ...prev, [name]: value }));
  }

  async function handleSubmit(event?: React.FormEvent<HTMLFormElement>) {
    event?.preventDefault();
    setError(null);
    setIsSubmitting(true);
    try {
      const created = await createPost(
        omitEmpty({
          title: values.title,
          content: values.content,
          slug: values.slug || undefined,
          excerpt: values.excerpt || undefined,
          metaTitle: values.metaTitle || undefined,
          metaDescription: values.metaDescription || undefined,
          canonicalUrl: values.canonicalUrl || undefined,
          categories: categories.length ? categories : undefined,
          tags: tags.length ? tags : undefined,
          featuredImageId: featuredImageId ?? undefined,
        }) as Parameters<typeof createPost>[0]
      );
      router.push(`/home/blog/${created.id}/edit`);
    } catch (err) {
      setError(
        err instanceof CmsApiError ? err : new CmsApiError(0, 'UNKNOWN', 'ایجاد مطلب ناموفق بود.')
      );
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <form onSubmit={handleSubmit}>
      <BlogEditorShell
        eyebrow="ارسال مطلب جدید"
        title="مطلب جدید"
        statusLabel="پیش‌نویس ذخیره‌نشده"
        description="مطلب به محض انتشار در پایگاه داده اصلی نمایه خواهد شد."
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
            <EditorActionButton type="submit" disabled={isSubmitting}>
              <Save className="ml-1.5 h-4 w-4" aria-hidden="true" />
              {isSubmitting ? 'در حال ذخیره...' : 'ذخیره پیش‌نویس'}
            </EditorActionButton>
            <EditorActionButton type="submit" primary disabled={isSubmitting}>
              <Check className="ml-1.5 h-4 w-4" aria-hidden="true" />
              ایجاد مطلب
            </EditorActionButton>
          </>
        }
        main={
          <>
            {error && (
              <Alert type={error.status === 403 ? 'warning' : 'error'} message={error.message} />
            )}
            {error?.details && error.details.length > 0 && (
              <ul className="core-card space-y-1 p-4 text-sm text-destructive">
                {error.details.map((detail, index) => (
                  <li key={`${detail.property ?? 'field'}-${index}`}>
                    {detail.property}: {Object.values(detail.constraints ?? {}).join('، ')}
                  </li>
                ))}
              </ul>
            )}
            {taxonomy.error && <Alert type="warning" message={taxonomy.error.message} />}
            <BlogTitleCard
              title={values.title}
              slug={values.slug}
              onTitleChange={(value) => setField('title', value)}
              onSlugChange={(value) => setField('slug', value)}
              disabled={isSubmitting}
            />
            <BlogContentEditor
              value={values.content}
              onChange={(value) => setField('content', value)}
              disabled={isSubmitting}
            />
            <BlogExcerptCard
              value={values.excerpt}
              onChange={(value) => setField('excerpt', value)}
              disabled={isSubmitting}
            />
          </>
        }
        sidebar={
          <>
            <section className="core-card p-5">
              <h2 className="mb-4 flex items-center gap-2 text-sm font-semibold text-foreground">
                <Save className="h-4 w-4 text-primary" aria-hidden="true" />
                تصویر شاخص
              </h2>
              <FeaturedImagePicker
                value={featuredImageId}
                onChange={setFeaturedImageId}
                label="تصویر شاخص مطلب"
              />
            </section>
            <BlogSeoPanel
              values={{
                metaTitle: values.metaTitle,
                metaDescription: values.metaDescription,
                canonicalUrl: values.canonicalUrl,
              }}
              onChange={setField}
              slug={values.slug}
              disabled={isSubmitting}
            />
            <BlogTaxonomyPanel
              categories={taxonomy.categories}
              tags={taxonomy.tags}
              selectedCategories={categories}
              selectedTags={tags}
              onCategoriesChange={setCategories}
              onTagsChange={setTags}
              disabled={isSubmitting || taxonomy.isLoading}
            />
          </>
        }
      />
    </form>
  );
}
