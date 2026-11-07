import type { Metadata, Viewport } from 'next';
import { PublicLayout } from '@/components/common/PublicLayout';
import { CTASection } from '@/components/sections/PageSections';
import AriaHero from '@/components/sections/AriaHero';
import Link from 'next/link';
import { Blocks, BrainCircuit, ShieldCheck, Sparkles, Workflow, DatabaseZap } from 'lucide-react';

export const metadata: Metadata = {
  title: 'آریا | پلتفرم یکپارچه کسب‌وکار',
  description:
    'آریا یک پلتفرم یکپارچه کسب‌وکار است که برای اتصال سیستم‌های موجود، جریان‌های کاری و داده‌ها به خودکار‌سازی قابل اعتماد و پشتیبانی تصمیم‌گیری ساخته شده است.',
};

const platformPillars = [
  {
    icon: <Blocks className="h-6 w-6" />,
    title: 'مدیریت عملیات کسب‌وکار',
    description:
      'خرید، موجودی انبار، ساختار محصول و درخواست چک؛ هر حوزه با دامنهٔ مشخص و فرآیندهای قابل پیگیری.',
    href: '/product#commerce',
  },
  {
    icon: <ShieldCheck className="h-6 w-6" />,
    title: 'مدیریت سرمایهٔ انسانی',
    description:
      'پروندهٔ پرسنلی، ساختار سازمانی، حضور و غیاب، مرخصی و مأموریت برای کارکنان و تیم منابع انسانی.',
    href: '/product#hr',
  },
  {
    icon: <DatabaseZap className="h-6 w-6" />,
    title: 'اطلاعات و مکاتبات',
    description:
      'ثبت، ارجاع و پیگیری نامه‌ها، به‌همراه پیام‌ها، اطلاعیه‌ها و پیوست‌های مجاز برای همکاری روزانه.',
    href: '/product#correspondence',
  },
  {
    icon: <BrainCircuit className="h-6 w-6" />,
    title: 'گزارش و تحلیل عملیات',
    description:
      'گزارش‌های حوزه‌ای و شاخص‌های تعریف‌شده برای مشاهدهٔ وضعیت کار؛ هوش مصنوعی لایه‌ای تکمیلی در مسیر توسعه است.',
    href: '/product#reporting',
  },
];

const capabilities = [
  {
    icon: <DatabaseZap className="h-6 w-6" />,
    title: 'اطلاعات در بستر مشترک',
    description:
      'ماژول‌ها در کنار هویت و دسترسی مشترک قرار می‌گیرند؛ قواعد و دادهٔ تخصصی هر حوزه در همان بخش مدیریت می‌شود.',
  },
  {
    icon: <Workflow className="h-6 w-6" />,
    title: 'گردش درخواست تا تصمیم',
    description:
      'برای نمونه، درخواست مرخصی از ثبت کارمند تا تصمیم مسئول مجاز و پیگیری وضعیت پیش می‌رود.',
  },
  {
    icon: <Sparkles className="h-6 w-6" />,
    title: 'توسعه، متناسب با نیاز',
    description:
      'اتصال سامانه‌ها و کاربردهای AI جداگانه ارزیابی می‌شوند. CRM و عامل‌های خودمختار هنوز به‌عنوان قابلیت آماده معرفی نمی‌شوند.',
  },
];

/**
 * The home page is obsidian in both themes (see `PublicLayout`), so the mobile browser chrome must be
 * tinted with the same base. The `(marketing)` group declares this for its twelve routes; `/` sits
 * outside that group and has to say it itself.
 */
export const viewport: Viewport = {
  themeColor: '#0b0f19',
};

export default function Home() {
  return (
    <PublicLayout>
      <>
        <AriaHero />

        <section className="section-shell">
          <div className="container-shell">
            <div className="mx-auto max-w-3xl text-center">
              <div className="eyebrow mb-5">چرا آریا</div>
              <h2 className="section-title">یک لایهٔ عملیاتی برای سازمان‌ها</h2>
              <p className="mt-5 text-lg leading-8 text-muted-foreground">
                بسیاری از سیستم‌ها پراکنده‌اند. آریا داده، دانش و اجرا را در یک مسیر عملیاتی
                می‌نشاند.
              </p>
            </div>
            <div className="mt-12 grid gap-6 md:grid-cols-2 lg:grid-cols-4">
              {platformPillars.map((pillar) => (
                <Link
                  key={pillar.title}
                  href={pillar.href}
                  className="card-panel block p-8 transition-colors hover:border-primary/50"
                >
                  <div className="mb-5 inline-flex rounded-2xl bg-surface-muted p-3 text-primary">
                    {pillar.icon}
                  </div>
                  <h3 className="text-lg font-semibold text-foreground">{pillar.title}</h3>
                  <p className="mt-3 text-sm leading-7 text-muted-foreground">
                    {pillar.description}
                  </p>
                </Link>
              ))}
            </div>
          </div>
        </section>

        <section className="section-shell border-y border-border/70 bg-surface-muted/60">
          <div className="container-shell">
            <div className="grid gap-10 lg:grid-cols-[1.05fr_0.95fr] lg:items-center">
              <div>
                <div className="eyebrow mb-5">معرفی پلتفرم</div>
                <h2 className="section-title">پشتیبان سازمان، نه جایگزین آن</h2>
                <p className="mt-5 max-w-2xl text-lg leading-8 text-muted-foreground">
                  آریا راهی عملی برای شتاب‌بخشی به عملیات فراهم می‌کند در حالی که سیستم‌ها و
                  کنترل‌های موجود حفظ می‌شود.
                </p>
              </div>
              <div className="card-panel p-8 md:p-10">
                <div className="grid gap-4 md:grid-cols-2">
                  {capabilities.map((capability) => (
                    <div
                      key={capability.title}
                      className="rounded-2xl border border-border/70 bg-surface p-5"
                    >
                      <div className="mb-3 inline-flex rounded-2xl bg-surface-muted p-3 text-primary">
                        {capability.icon}
                      </div>
                      <h3 className="text-base font-semibold text-foreground">
                        {capability.title}
                      </h3>
                      <p className="mt-2 text-sm leading-7 text-muted-foreground">
                        {capability.description}
                      </p>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>
        </section>

        <section className="section-shell">
          <div className="container-shell">
            <div className="mx-auto max-w-3xl text-center">
              <div className="eyebrow mb-5">آمادگی سازمانی</div>
              <h2 className="section-title">قابل بررسی و مناسب مقیاس سازمانی</h2>
              <p className="mt-5 text-lg leading-8 text-muted-foreground">
                از شفافیت معماری تا گزینه‌های استقرار؛ آریا برای گفتگو‌های جدیِ سازمانی طراحی شده
                است.
              </p>
            </div>
            <div className="mt-12 grid gap-6 md:grid-cols-3">
              {[
                ['معماری', 'ساختار شفاف پلتفرم برای ارزیابی فنی و برنامه‌ریزی.'],
                ['امنیت', 'حاکمیت، کنترل‌ها و الگو‌های استقرار مطمئن.'],
                ['یکپارچگی', 'ارتباط و هماهنگی با سیستم‌های موجود سازمان.'],
              ].map(([title, description]) => (
                <div key={title} className="card-panel p-8">
                  <h3 className="text-lg font-semibold text-foreground">{title}</h3>
                  <p className="mt-3 text-sm leading-7 text-muted-foreground">{description}</p>
                </div>
              ))}
            </div>
          </div>
        </section>

        <CTASection
          title="مشاهدهٔ تناسب آریا با سازمان شما"
          description="درخواست یک دموی سازمانیِ سفارشی و آغاز گفتگو دربارهٔ معماری، عملیات و آماده‌سازی فنی."
          primaryButtonText="درخواست دموی سازمانی"
          primaryButtonHref="/request-demo"
          secondaryButtonText="تماس با تیم"
          secondaryButtonHref="/contact"
        />
      </>
    </PublicLayout>
  );
}
