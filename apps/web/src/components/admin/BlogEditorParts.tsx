'use client';

import * as React from 'react';
import Link from 'next/link';
import {
  Bold,
  Check,
  ChevronDown,
  Code2,
  FileText,
  FolderOpen,
  Hash,
  Image as ImageIcon,
  Italic,
  Link2,
  List,
  ListOrdered,
  Maximize2,
  Quote,
  RotateCcw,
  Search,
  Strikethrough,
  Table2,
  Tag,
  Type,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import {
  BlogCategory,
  BlogTag,
  CmsApiError,
  listBlogCategories,
  listBlogTags,
} from '@/lib/cms-api';
import { SimpleMarkdown } from '@/lib/simple-markdown';

const fieldClass =
  'rounded-lg border-border/80 bg-muted/20 text-foreground shadow-none focus:border-primary focus:ring-2 focus:ring-primary/20';

function iconButtonClass(active = false) {
  return `inline-flex h-8 w-8 items-center justify-center rounded-lg border transition-colors ${
    active
      ? 'border-primary/30 bg-primary/10 text-primary'
      : 'border-transparent text-muted-foreground hover:border-border hover:bg-muted/50 hover:text-foreground'
  }`;
}

export function BlogEditorShell({
  title,
  eyebrow,
  statusLabel,
  description,
  actions,
  main,
  sidebar,
}: {
  title: string;
  eyebrow: string;
  statusLabel: string;
  description: string;
  actions: React.ReactNode;
  main: React.ReactNode;
  sidebar: React.ReactNode;
}) {
  return (
    <div className="min-h-[calc(100vh-8rem)] space-y-5 pb-10">
      <div className="sticky top-0 z-20 -mx-2 border-b border-border/70 bg-background/85 px-2 py-3 backdrop-blur-xl sm:-mx-4 sm:px-4">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex min-w-0 items-start gap-3">
            <Link
              href="/home/blog"
              aria-label="بازگشت به فهرست مطالب"
              className="mt-0.5 inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-border bg-card text-muted-foreground transition-colors hover:border-primary/40 hover:text-primary"
            >
              <RotateCcw className="h-4 w-4 -scale-x-100" aria-hidden="true" />
            </Link>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                <span>مدیریت محتوا</span>
                <ChevronDown className="h-3 w-3 -rotate-90" aria-hidden="true" />
                <span className="rounded-full border border-primary/20 bg-primary/10 px-2 py-0.5 font-medium text-primary">
                  {eyebrow}
                </span>
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <h1 className="truncate text-xl font-bold text-foreground sm:text-2xl">{title}</h1>
                <span className="rounded-full border border-border bg-muted/30 px-2.5 py-1 text-xs font-medium text-muted-foreground">
                  {statusLabel}
                </span>
              </div>
              <p className="mt-1 hidden text-xs text-muted-foreground sm:block">{description}</p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2 lg:justify-end">{actions}</div>
        </div>
      </div>

      <div className="grid grid-cols-1 items-start gap-5 xl:grid-cols-12">
        <div className="order-2 flex flex-col gap-5 xl:order-1 xl:col-span-8">{main}</div>
        <aside className="order-1 flex flex-col gap-5 xl:order-2 xl:col-span-4">{sidebar}</aside>
      </div>
    </div>
  );
}

export function EditorActionButton({
  children,
  primary = false,
  ...props
}: React.ComponentProps<typeof Button> & { primary?: boolean }) {
  return (
    <Button
      {...props}
      className={`h-10 rounded-xl px-4 text-xs sm:text-sm ${
        primary
          ? 'bg-primary text-primary-foreground shadow-[0_10px_30px_-12px_oklch(var(--primary)/0.65)] hover:bg-primary/95'
          : 'border border-border bg-card text-foreground hover:border-primary/35 hover:bg-muted/40 hover:text-primary'
      } ${props.className ?? ''}`}
    >
      {children}
    </Button>
  );
}

export function BlogTitleCard({
  title,
  slug,
  onTitleChange,
  onSlugChange,
  disabled,
}: {
  title: string;
  slug: string;
  onTitleChange: (value: string) => void;
  onSlugChange: (value: string) => void;
  disabled?: boolean;
}) {
  return (
    <section className="core-card overflow-hidden">
      <div className="border-b border-border/70 px-5 py-4 sm:px-6">
        <div className="flex items-center justify-between gap-3">
          <label htmlFor="title" className="text-sm font-semibold text-foreground">
            عنوان
            <span className="mr-1 text-destructive">*</span>
          </label>
          <span className="font-mono text-xs text-muted-foreground">{title.length} / ۲۰۰</span>
        </div>
      </div>
      <div className="space-y-5 p-5 sm:p-6">
        <input
          id="title"
          name="title"
          aria-label="عنوان*"
          value={title}
          onChange={(event) => onTitleChange(event.target.value)}
          required
          minLength={5}
          maxLength={200}
          disabled={disabled}
          placeholder="عنوان جذاب، شفاف و حرفه‌ای برای مطلب خود بنویسید…"
          className="w-full rounded-xl border border-input bg-muted/20 px-4 py-3.5 text-lg font-bold text-foreground placeholder:text-muted-foreground focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20 disabled:opacity-60"
        />
        <div className="border-t border-border/60 pt-5">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <label htmlFor="slug" className="text-xs font-medium text-foreground">
              نامک (اسلاگ اینترنتی)
            </label>
            <button
              type="button"
              onClick={() => onSlugChange(generateSlug(title))}
              className="inline-flex items-center gap-1 text-xs font-medium text-primary transition-colors hover:text-primary/80"
            >
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              ایجاد خودکار از عنوان
            </button>
          </div>
          <div
            dir="ltr"
            className="flex overflow-hidden rounded-xl border border-input bg-muted/20 focus-within:border-primary focus-within:ring-2 focus-within:ring-primary/20"
          >
            <span className="select-none border-e border-border/70 bg-muted/40 px-3 py-3 font-mono text-xs text-muted-foreground">
              /blog/
            </span>
            <input
              id="slug"
              name="slug"
              value={slug}
              onChange={(event) => onSlugChange(event.target.value)}
              maxLength={120}
              disabled={disabled}
              placeholder="my-post-slug"
              className="w-full bg-transparent px-3 py-3 font-mono text-sm text-primary placeholder:text-muted-foreground focus:outline-none disabled:opacity-60"
            />
          </div>
        </div>
      </div>
    </section>
  );
}

type EditorMode = 'write' | 'markdown' | 'preview';

export function BlogContentEditor({
  value,
  onChange,
  disabled,
}: {
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
}) {
  const [mode, setMode] = React.useState<EditorMode>('write');
  const [direction, setDirection] = React.useState<'rtl' | 'ltr'>('rtl');
  const words = countWords(value);
  const readingMinutes = Math.max(0, Math.ceil(words / 220));

  function insertText(before: string, after = '', fallback = '') {
    const textarea = document.getElementById('content') as HTMLTextAreaElement | null;
    if (!textarea) return;
    const start = textarea.selectionStart;
    const end = textarea.selectionEnd;
    const selected = value.slice(start, end) || fallback;
    const next = `${value.slice(0, start)}${before}${selected}${after}${value.slice(end)}`;
    onChange(next);
    requestAnimationFrame(() => {
      textarea.focus();
      textarea.setSelectionRange(start + before.length, start + before.length + selected.length);
    });
  }

  const tools: Array<{ label: string; icon: React.ReactNode; run: () => void }> = [
    {
      label: 'ضخیم',
      icon: <Bold className="h-4 w-4" />,
      run: () => insertText('**', '**', 'متن ضخیم'),
    },
    {
      label: 'مورب',
      icon: <Italic className="h-4 w-4" />,
      run: () => insertText('*', '*', 'متن مورب'),
    },
    {
      label: 'خط‌خورده',
      icon: <Strikethrough className="h-4 w-4" />,
      run: () => insertText('~~', '~~', 'متن'),
    },
    {
      label: 'کد درون‌خطی',
      icon: <Code2 className="h-4 w-4" />,
      run: () => insertText('`', '`', 'code'),
    },
    {
      label: 'لیست نامرتب',
      icon: <List className="h-4 w-4" />,
      run: () => insertText('\n- ', '', 'مورد فهرست'),
    },
    {
      label: 'لیست مرتب',
      icon: <ListOrdered className="h-4 w-4" />,
      run: () => insertText('\n1. ', '', 'مورد فهرست'),
    },
    {
      label: 'نقل‌قول',
      icon: <Quote className="h-4 w-4" />,
      run: () => insertText('\n> ', '', 'نقل‌قول'),
    },
    {
      label: 'پیوند',
      icon: <Link2 className="h-4 w-4" />,
      run: () => insertText('[', '](https://example.com)', 'متن پیوند'),
    },
    {
      label: 'تصویر',
      icon: <ImageIcon className="h-4 w-4" />,
      run: () => insertText('![', '](https://example.com/image.png)', 'متن جایگزین'),
    },
    {
      label: 'جدول',
      icon: <Table2 className="h-4 w-4" />,
      run: () => insertText('\n| ستون ۱ | ستون ۲ |\n|---|---|\n| مقدار | مقدار |\n', '', ''),
    },
  ];

  return (
    <section className="core-card overflow-hidden focus-within:border-primary/40 focus-within:ring-2 focus-within:ring-primary/10">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border/70 bg-muted/20 px-4 py-3">
        <div className="flex flex-wrap items-center gap-3">
          <label
            htmlFor="content"
            className="inline-flex items-center gap-2 text-sm font-semibold text-foreground"
          >
            <FileText className="h-4 w-4 text-primary" aria-hidden="true" />
            محتوا
            <span className="text-destructive">*</span>
          </label>
          <div className="flex rounded-lg border border-border bg-background p-0.5 text-xs">
            {[
              ['write', 'ویرایش متنی'],
              ['markdown', 'کد مارک‌داون'],
              ['preview', 'پیش‌نمایش همزمان'],
            ].map(([value, label]) => (
              <button
                key={value}
                type="button"
                onClick={() => setMode(value as EditorMode)}
                data-editor-mode={value}
                className={`rounded-md px-2.5 py-1.5 transition-colors ${
                  mode === value
                    ? 'bg-primary text-primary-foreground'
                    : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
        <div className="flex items-center gap-1 text-muted-foreground">
          <button
            type="button"
            title="راهنمای مارک‌داون"
            className={iconButtonClass()}
            onClick={() => setMode('markdown')}
          >
            <Search className="h-4 w-4" aria-hidden="true" />
          </button>
          <button
            type="button"
            title="تمام صفحه"
            className={iconButtonClass()}
            onClick={(event) => event.currentTarget.closest('section')?.requestFullscreen?.()}
          >
            <Maximize2 className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-1 border-b border-border/70 bg-muted/10 px-3 py-2">
        <Select
          aria-label="سطح تیتر"
          name="headingLevel"
          id="headingLevel"
          value=""
          onChange={(event) => {
            const level = event.target.value;
            if (!level) return;
            insertText(`\n${'#'.repeat(Number(level))} `, '', 'تیتر جدید');
            event.target.value = '';
          }}
          options={[
            { value: '', label: 'تیتر' },
            { value: '1', label: 'تیتر ۱' },
            { value: '2', label: 'تیتر ۲' },
            { value: '3', label: 'تیتر ۳' },
          ]}
          className="!w-32 !rounded-lg !py-1.5 text-xs"
          disabled={disabled || mode === 'preview'}
        />
        <span className="mx-1 h-5 w-px bg-border" />
        {tools.map((tool) => (
          <button
            key={tool.label}
            type="button"
            title={tool.label}
            aria-label={tool.label}
            onClick={tool.run}
            disabled={disabled || mode === 'preview'}
            className={iconButtonClass()}
          >
            {tool.icon}
          </button>
        ))}
        <div className="mr-auto flex items-center gap-1 border-e-0 border-s border-border pe-0 ps-2">
          <button
            type="button"
            onClick={() => setDirection('rtl')}
            className={iconButtonClass(direction === 'rtl')}
            title="راست‌به‌چپ"
          >
            <Type className="h-4 w-4" aria-hidden="true" />
            <span className="sr-only">RTL</span>
          </button>
          <button
            type="button"
            onClick={() => setDirection('ltr')}
            className={iconButtonClass(direction === 'ltr')}
            title="چپ‌به‌راست"
          >
            <Type className="h-4 w-4" aria-hidden="true" />
            <span className="sr-only">LTR</span>
          </button>
        </div>
      </div>

      {mode === 'preview' ? (
        <div dir={direction} className="min-h-[380px] bg-card p-5 sm:p-6">
          {value.trim() ? (
            <SimpleMarkdown content={value} />
          ) : (
            <p className="text-sm text-muted-foreground">برای پیش‌نمایش، محتوا را بنویسید.</p>
          )}
        </div>
      ) : (
        <textarea
          id="content"
          name="content"
          aria-label="محتوا*"
          dir={direction}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          required
          minLength={20}
          rows={16}
          disabled={disabled}
          placeholder="شروع به نگارش متن پست خود کنید… می‌توانید از ساختار استاندارد Markdown استفاده کنید."
          className="min-h-[380px] w-full resize-y border-0 bg-card px-5 py-4 text-sm leading-8 text-foreground placeholder:text-muted-foreground focus:outline-none disabled:opacity-60 sm:text-base"
        />
      )}

      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border/70 bg-muted/20 px-4 py-2.5 text-xs text-muted-foreground">
        <div className="flex flex-wrap items-center gap-4">
          <span>
            تعداد واژه‌ها:{' '}
            <strong className="font-mono text-foreground">{toPersianDigits(words)}</strong> کلمه
          </span>
          <span>
            زمان تخمینی مطالعه:{' '}
            <strong className="font-mono text-foreground">{toPersianDigits(readingMinutes)}</strong>{' '}
            دقیقه
          </span>
        </div>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2 w-2 rounded-full bg-success" />
          موتور ویرایشگر آماده است
        </span>
      </div>
    </section>
  );
}

export function BlogExcerptCard({
  value,
  onChange,
  disabled,
}: {
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
}) {
  return (
    <section className="core-card p-5 sm:p-6">
      <div className="mb-2 flex items-center justify-between gap-3">
        <label htmlFor="excerpt" className="text-sm font-semibold text-foreground">
          خلاصه و چکیده مطلب{' '}
          <span className="text-xs font-normal text-muted-foreground">(اختیاری)</span>
        </label>
        <span className="font-mono text-xs text-muted-foreground">{value.length} / ۵۰۰</span>
      </div>
      <textarea
        id="excerpt"
        name="excerpt"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        maxLength={500}
        rows={4}
        disabled={disabled}
        placeholder="خلاصه‌ای یک تا دو خطی از هدف اصلی این مقاله بنویسید تا در نتایج فید و کارت‌های اشتراک‌گذاری اجتماعی نمایش داده شود…"
        className="w-full resize-y rounded-xl border border-input bg-muted/20 px-4 py-3 text-sm leading-7 text-foreground placeholder:text-muted-foreground focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20 disabled:opacity-60"
      />
    </section>
  );
}

export function BlogSeoPanel({
  values,
  onChange,
  slug,
  disabled,
}: {
  values: { metaTitle: string; metaDescription: string; canonicalUrl: string };
  onChange: (name: string, value: string) => void;
  slug: string;
  disabled?: boolean;
}) {
  return (
    <section className="core-card p-5">
      <div className="mb-4 flex items-center justify-between gap-2">
        <h2 className="inline-flex items-center gap-2 text-sm font-semibold text-foreground">
          <Search className="h-4 w-4 text-success" aria-hidden="true" />
          تنظیمات سئو
        </h2>
        <span className="rounded-full border border-success/25 bg-success/10 px-2 py-0.5 text-[11px] font-medium text-success">
          امتیاز: —
        </span>
      </div>
      <div className="mb-4 rounded-xl border border-primary/15 bg-primary/5 p-3 text-xs leading-6">
        <div dir="ltr" className="mb-1 truncate font-mono text-primary">
          https://aria.test/blog/{slug || 'my-post-slug'}
        </div>
        <div className="font-medium text-foreground">
          {values.metaTitle || 'عنوان سئو مطلب | سامانه آریا'}
        </div>
        <p className="mt-1 text-muted-foreground">
          {values.metaDescription ||
            'توضیحات متای بهینه‌سازی‌شده برای موتورهای جستجو در این بخش نمایش داده می‌شود.'}
        </p>
      </div>
      <div className="space-y-4">
        <Input
          label="عنوان سئو"
          name="metaTitle"
          id="metaTitle"
          value={values.metaTitle}
          onChange={(event) => onChange('metaTitle', event.target.value)}
          maxLength={60}
          disabled={disabled}
          className={fieldClass}
          hint={<span dir="ltr">{values.metaTitle.length} / 60</span>}
        />
        <Textarea
          label="توضیح سئو"
          name="metaDescription"
          id="metaDescription"
          value={values.metaDescription}
          onChange={(event) => onChange('metaDescription', event.target.value)}
          maxLength={160}
          rows={3}
          disabled={disabled}
          className={fieldClass}
        />
        <Input
          label="نشانی کانونیکال"
          name="canonicalUrl"
          id="canonicalUrl"
          type="url"
          value={values.canonicalUrl}
          onChange={(event) => onChange('canonicalUrl', event.target.value)}
          placeholder="https://example.com/blog/my-post"
          disabled={disabled}
          className={fieldClass}
        />
      </div>
    </section>
  );
}

export function BlogTaxonomyPanel({
  categories,
  tags,
  selectedCategories,
  selectedTags,
  onCategoriesChange,
  onTagsChange,
  disabled,
}: {
  categories: BlogCategory[];
  tags: BlogTag[];
  selectedCategories: string[];
  selectedTags: string[];
  onCategoriesChange: (next: string[]) => void;
  onTagsChange: (next: string[]) => void;
  disabled?: boolean;
}) {
  return (
    <section className="core-card space-y-5 p-5">
      <div>
        <h2 className="mb-3 inline-flex items-center gap-2 text-sm font-semibold text-foreground">
          <FolderOpen className="h-4 w-4 text-primary" aria-hidden="true" />
          دسته‌بندی و برچسب‌ها
        </h2>
        <label
          htmlFor="blog-category"
          className="mb-2 block text-xs font-medium text-muted-foreground"
        >
          دسته‌بندی اصلی
        </label>
        <div className="grid gap-2">
          {categories.length === 0 ? (
            <p className="rounded-lg border border-dashed border-border p-3 text-xs text-muted-foreground">
              دسته‌بندی فعالی وجود ندارد.
            </p>
          ) : (
            categories.map((category) => (
              <label
                key={category.id}
                className="flex cursor-pointer items-center gap-2 rounded-lg border border-border bg-muted/20 px-3 py-2 text-sm transition-colors hover:border-primary/30"
              >
                <input
                  type="checkbox"
                  checked={selectedCategories.includes(category.id)}
                  onChange={(event) =>
                    onCategoriesChange(
                      toggleId(selectedCategories, category.id, event.target.checked)
                    )
                  }
                  disabled={disabled}
                  className="h-4 w-4 rounded border-border text-primary focus:ring-primary/20"
                />
                <span>{category.name}</span>
              </label>
            ))
          )}
        </div>
      </div>
      <div>
        <span className="mb-2 inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
          <Tag className="h-3.5 w-3.5" aria-hidden="true" />
          برچسب‌ها
        </span>
        <div className="flex flex-wrap gap-2">
          {tags.length === 0 ? (
            <p className="w-full rounded-lg border border-dashed border-border p-3 text-xs text-muted-foreground">
              برچسب فعالی وجود ندارد.
            </p>
          ) : (
            tags.map((tag) => {
              const selected = selectedTags.includes(tag.id);
              return (
                <button
                  key={tag.id}
                  type="button"
                  onClick={() => onTagsChange(toggleId(selectedTags, tag.id, !selected))}
                  disabled={disabled}
                  className={`inline-flex items-center gap-1 rounded-full border px-3 py-1.5 text-xs font-medium transition-colors ${
                    selected
                      ? 'border-primary/30 bg-primary/10 text-primary'
                      : 'border-border bg-muted/20 text-muted-foreground hover:border-primary/25 hover:text-foreground'
                  }`}
                >
                  <Hash className="h-3 w-3" aria-hidden="true" />
                  {tag.name}
                  {selected && <Check className="h-3 w-3" aria-hidden="true" />}
                </button>
              );
            })
          )}
        </div>
      </div>
    </section>
  );
}

export function useBlogTaxonomy() {
  const [categories, setCategories] = React.useState<BlogCategory[]>([]);
  const [tags, setTags] = React.useState<BlogTag[]>([]);
  const [error, setError] = React.useState<CmsApiError | null>(null);
  const [isLoading, setIsLoading] = React.useState(true);

  React.useEffect(() => {
    let cancelled = false;
    Promise.all([listBlogCategories(), listBlogTags()])
      .then(([nextCategories, nextTags]) => {
        if (cancelled) return;
        setCategories(Array.isArray(nextCategories) ? nextCategories : []);
        setTags(Array.isArray(nextTags) ? nextTags : []);
      })
      .catch((err: unknown) => {
        if (!cancelled)
          setError(
            err instanceof CmsApiError
              ? err
              : new CmsApiError(0, 'UNKNOWN', 'بار‌گذاری دسته‌بندی و برچسب ناموفق بود.')
          );
      })
      .finally(() => {
        if (!cancelled) setIsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return { categories, tags, error, isLoading };
}

function toggleId(ids: string[], id: string, checked: boolean) {
  return checked ? Array.from(new Set([...ids, id])) : ids.filter((item) => item !== id);
}

function countWords(value: string) {
  return value.trim().split(/\s+/).filter(Boolean).length;
}

function toPersianDigits(value: number) {
  return new Intl.NumberFormat('fa-IR', { maximumFractionDigits: 0 }).format(value);
}

function generateSlug(title: string) {
  const normalized = title
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, '')
    .trim()
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .slice(0, 120);
  return normalized || `post-${Date.now().toString(36)}`;
}
