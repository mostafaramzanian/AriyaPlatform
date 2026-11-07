import Link from 'next/link';
import { PublicLayout } from '@/components/common/PublicLayout';
import { HeroSection, FeatureGrid, CTASection } from '@/components/sections/PageSections';
import { buildMeta } from '@/lib/seo';
import { Code2, Workflow, ShieldCheck } from 'lucide-react';

export const metadata = buildMeta({
  title: 'یکپارچه‌سازی‌ها',
  description:
    'APIهای REST و اتصال n8n در آریا؛ بررسی دامنه، مجوزها و نیازهای توسعه برای اتصال سامانه‌های سازمان.',
  canonical: '/integrations',
});

export default function IntegrationsPage() {
  return (
    <PublicLayout>
      <HeroSection
        eyebrow="یکپارچه‌سازی"
        title="اتصال سامانه‌ها، بر پایهٔ قرارداد روشن"
        description="یکپارچه‌سازی از شناخت داده، فرآیند و سطح دسترسی شروع می‌شود. آریا زیرساخت API و اتصال اتوماسیون دارد؛ سازگاری هر سامانهٔ بیرونی باید جداگانه بررسی شود."
      >
        <Link href="/request-demo" className="btn-primary">
          درخواست دموی سازمانی
        </Link>
        <a href="#developer-section" className="btn-secondary">
          پیش‌نیازهای فنی
        </a>
      </HeroSection>
      {/* Integration Features */}
      <section className="section-shell">
        <div className="container-shell">
          <h2 className="section-title mb-10">زیرساختی که امروز وجود دارد</h2>
          <FeatureGrid
            features={[
              {
                icon: <Code2 className="h-6 w-6" />,
                title: 'APIهای REST ماژول‌ها',
                description:
                  'ماژول‌ها از قراردادهای HTTP استفاده می‌کنند. انتخاب مسیر مجاز، روش احراز هویت و نسخهٔ قرارداد باید برای هر اتصال بررسی شود.',
              },
              {
                icon: <Workflow className="h-6 w-6" />,
                title: 'اتصال n8n؛ وابسته به پیکربندی',
                description:
                  'تنظیم اتصال، آزمون آن و مشاهدهٔ وضعیت اجراها در زیرساخت فعلی وجود دارد. استفاده به موتور بیرونی، تنظیمات و فعال‌سازی محیط نیاز دارد.',
              },
              {
                icon: <ShieldCheck className="h-6 w-6" />,
                title: 'callback با احراز اصالت',
                description:
                  'مسیر بازگشت نتیجهٔ اتصال، امضای HMAC را بررسی می‌کند. این قراردادِ مشخص را نباید وبهوک عمومی برای همهٔ سامانه‌ها فرض کرد.',
              },
            ]}
          />
        </div>
      </section>
      {/* System Connectors */}
      <section className="section-shell bg-surface/50">
        <div className="container-shell max-w-4xl">
          <div className="eyebrow mb-5">حدود قابلیت</div>
          <h2 className="section-title">اتصال اختصاصی، نه کتابخانهٔ کانکتور آماده</h2>
          <p className="mt-5 text-lg leading-8 text-muted-foreground">
            برای اتصال حسابداری، فروش، منابع انسانی یا سامانهٔ اختصاصی شما، ابتدا API و قالب دادهٔ
            مقصد بررسی می‌شود. این صفحه وجود کانکتور آماده برای آن سامانه‌ها، GraphQL عمومی یا SDK
            رسمی چندزبانه را ادعا نمی‌کند. زمان و هزینهٔ اتصال پس از تعیین دامنه مشخص می‌شوند.
          </p>
        </div>
      </section>
      {/* Use Cases */}
      <section className="section-shell">
        <div className="container-shell">
          <h2 className="section-title mb-10">مسیر بررسی یک اتصال</h2>
          <ol className="grid gap-6 md:grid-cols-3">
            {[
              [
                'شناخت قرارداد',
                'داده‌های ورودی و خروجی، شناسه‌ها، مالک داده و محدودیت‌های سامانهٔ مقصد مشخص شوند.',
              ],
              [
                'تعیین رفتار خطا',
                'اعتبارسنجی، جلوگیری از تکرار، timeout و رفتار تلاش مجدد برای همان اتصال طراحی شوند. وجود صف خطای عمومی فرض نمی‌شود.',
              ],
              [
                'آزمون و پذیرش',
                'با دادهٔ آزمایشی، دسترسی مجاز و غیرمجاز و تطابق نتیجه در دو سامانه بررسی شود؛ سپس دربارهٔ بهره‌برداری تصمیم بگیرید.',
              ],
            ].map(([title, text]) => (
              <li key={title} className="card-panel p-8">
                <h3 className="font-semibold text-foreground">{title}</h3>
                <p className="mt-4 text-sm leading-8 text-muted-foreground">{text}</p>
              </li>
            ))}
          </ol>
        </div>
      </section>
      {/* Developer Resources */}
      <section id="developer-section" className="section-shell bg-surface/50">
        <div className="container-shell max-w-4xl">
          <h2 className="section-title">برای بررسی فنی چه اطلاعاتی لازم است؟</h2>
          <p className="mt-5 text-lg leading-8 text-muted-foreground">
            نام و نسخهٔ سامانه، مستندات API، نمونهٔ غیرحساس داده، جهت تبادل و محدودیت‌های امنیتی را
            آماده کنید. این سایت فعلاً پرتال عمومی توسعه‌دهندگان، دریافت SDK یا حساب توسعه‌دهنده
            منتشر نکرده است.
          </p>
          <Link href="/contact" className="btn-secondary mt-6">
            هماهنگی بررسی فنی
          </Link>
        </div>
      </section>
      {/* Quick Start */}
      <section className="section-shell">
        <div className="container-shell max-w-4xl">
          <h2 className="section-title">از یک سناریوی محدود شروع کنید</h2>
          <p className="mt-5 text-lg leading-8 text-muted-foreground">
            یک نوع داده یا یک مرحلهٔ فرآیند را برای آزمون انتخاب کنید. اتصال موفق به تنظیمات محیط،
            مجوزها و قرارداد دو طرف وابسته است؛ وعدهٔ راه‌اندازی چنددقیقه‌ای بدون این بررسی قابل
            اتکا نیست.
          </p>
        </div>
      </section>
      <CTASection
        title="نیاز اتصال سازمانتان را مشخص کنیم"
        description="سامانهٔ مقصد و سناریوی تبادل را مطرح کنید تا بخش موجود و نیاز به توسعهٔ اختصاصی روشن شود."
        primaryButtonText="درخواست دموی سازمانی"
        primaryButtonHref="/request-demo"
        secondaryButtonText="معماری و امنیت"
        secondaryButtonHref="/architecture"
      />
    </PublicLayout>
  );
}
