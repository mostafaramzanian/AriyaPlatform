import Link from 'next/link';
import { PublicLayout } from '@/components/common/PublicLayout';
import { HeroSection, CTASection } from '@/components/sections/PageSections';
import { buildMeta } from '@/lib/seo';

export const metadata = buildMeta({
  title: 'منابع و راهنمای ارزیابی',
  description: 'مسیر آشنایی با پلتفرم آریا، معماری، اتصال‌ها و پاسخ به پرسش‌های ارزیابی و استقرار.',
  canonical: '/resources',
});

export default function ResourcesPage() {
  return (
    <PublicLayout>
      <HeroSection
        eyebrow="راهنمای ارزیابی"
        title="منابع برای تصمیم آگاهانه"
        description="از شناخت قابلیت‌ها تا بررسی معماری و برآورد هزینه، مسیر ارزیابی آریا را با اطلاعات روشن دنبال کنید. کتابخانهٔ عمومی آموزش و مستندات API هنوز منتشر نشده است."
      >
        <Link href="/request-demo" className="btn-primary">
          درخواست دموی سازمانی
        </Link>
        <a href="#categories" className="btn-secondary">
          مرور مطالب موجود
        </a>
      </HeroSection>
      {/* Resource Categories */}
      <section id="categories" className="section-shell">
        <div className="container-shell">
          <h2 className="section-title mb-10">صفحات راهنمای موجود</h2>
          <div className="grid gap-6 md:grid-cols-2 lg:grid-cols-3">
            {[
              [
                '/product',
                'نمای کلی پلتفرم',
                'حوزه‌های عملیاتی، کاربران هر بخش و حدود قابلیت‌های فعلی.',
              ],
              [
                '/architecture',
                'معماری و امنیت',
                'هستهٔ مشترک، دسترسی‌ها و ملاحظات استقرار پلتفرم در سازمان.',
              ],
              [
                '/integrations',
                'یکپارچه‌سازی‌ها',
                'روش‌های اتصال موجود و پیش‌نیازهای بررسی سامانهٔ مقصد.',
              ],
              [
                '/ai-platform',
                'هوش مصنوعی در آریا',
                'تفکیک زیرساخت فعلی از کاربردهای در مسیر توسعه.',
              ],
              ['/pricing', 'مدل تجاری', 'عوامل تعیین دامنه و هزینه، بدون قیمت ساختگی.'],
              [
                '/blog',
                'مقالات منتشرشده',
                'مطالبی که از مسیر انتشار وبلاگ در دسترس قرار گرفته‌اند.',
              ],
            ].map(([href, title, text]) => (
              <Link
                key={href}
                href={href}
                className="card-panel p-8 transition hover:border-primary/40"
              >
                <h3 className="text-lg font-semibold text-foreground">{title}</h3>
                <p className="mt-3 text-sm leading-8 text-muted-foreground">{text}</p>
                <span className="mt-5 inline-block text-sm text-primary">مشاهدهٔ صفحه</span>
              </Link>
            ))}
          </div>
        </div>
      </section>
      {/* Learning Paths */}
      <section className="section-shell bg-surface/50">
        <div className="container-shell max-w-4xl">
          <h2 className="section-title">مسیر پیشنهادی ارزیابی</h2>
          <ol className="mt-6 space-y-4 text-sm leading-8 text-muted-foreground">
            <li>
              مدیر کسب‌وکار: قابلیت‌ها را در صفحهٔ پلتفرم بررسی و یک سناریوی عملیاتی برای دمو انتخاب
              کند.
            </li>
            <li>مدیر فناوری: معماری، محدودیت‌های دسترسی و نیازهای اتصال را بررسی کند.</li>
            <li>
              مسئول منابع انسانی یا عملیات: گردش درخواست و نقش تصمیم‌گیران را در دموی مرتبط ارزیابی
              کند.
            </li>
          </ol>
        </div>
      </section>
      {/* Featured Resources */}
      <section className="section-shell">
        <div className="container-shell max-w-4xl">
          <h2 className="section-title">اسناد و آموزش‌های تکمیلی</h2>
          <p className="mt-5 text-lg leading-8 text-muted-foreground">
            در این نسخه، دورهٔ آموزشی، وبینار، فایل راهنما یا مرجع عمومی API برای دریافت منتشر نشده
            است. برای بررسی نیازهای آموزشی و مستندات مورد نیاز پروژه، از فرم تماس استفاده کنید؛
            دامنهٔ آموزش و پشتیبانی باید در توافق همکاری مشخص شود.
          </p>
        </div>
      </section>
      {/* FAQ Section */}
      <section className="section-shell bg-surface/50">
        <div className="container-shell max-w-4xl">
          <h2 className="section-title mb-8">پرسش‌های متداول</h2>
          <div className="space-y-4">
            {[
              [
                'استقرار چقدر طول می‌کشد؟',
                'مدت استقرار به ماژول‌ها، آمادگی داده، اتصال‌ها و نیازهای سازمان وابسته است. برنامهٔ زمانی پس از بررسی دامنه تعیین می‌شود.',
              ],
              [
                'آیا اتصال آماده به سامانهٔ ما وجود دارد؟',
                'باید نسخه و قرارداد سامانهٔ شما بررسی شود. وجود API و اتصال n8n، به معنای وجود کانکتور آماده برای همهٔ محصولات نیست.',
              ],
              [
                'آیا گواهی رسمی انطباق ارائه می‌شود؟',
                'در این سایت ادعای گواهی رسمی مطرح نشده است. الزامات و شواهد مورد نیاز شما باید در ارزیابی فنی و حقوقی بررسی شوند.',
              ],
              [
                'چه آموزش و پشتیبانی‌ای دریافت می‌کنیم؟',
                'دامنهٔ آموزش، مسئولیت نگهداری و سطح پشتیبانی بر اساس پروژه و توافق تجاری مشخص می‌شود؛ تعهد یکسان برای همهٔ مشتریان اعلام نشده است.',
              ],
            ].map(([q, a]) => (
              <details key={q} className="card-panel p-6">
                <summary className="cursor-pointer font-semibold text-foreground">{q}</summary>
                <p className="mt-4 text-sm leading-8 text-muted-foreground">{a}</p>
              </details>
            ))}
          </div>
        </div>
      </section>
      {/* Support Section */}
      <section className="section-shell">
        <div className="container-shell max-w-4xl">
          <h2 className="section-title">پرسش مشخصی دارید؟</h2>
          <p className="mt-5 text-lg leading-8 text-muted-foreground">
            موضوع، حوزهٔ کاری و محدودیت اصلی خود را در فرم تماس بنویسید. از ارسال اطلاعات محرمانه یا
            کلیدهای دسترسی خودداری کنید.
          </p>
          <Link href="/contact" className="btn-secondary mt-6">
            تماس با تیم آریا
          </Link>
        </div>
      </section>
      <CTASection
        title="قابلیت مرتبط با کارتان را ببینید"
        description="به‌جای معرفی کلی، یک فرآیند واقعی و دامنهٔ مورد نیاز سازمان را برای دمو انتخاب کنید."
        primaryButtonText="درخواست دموی سازمانی"
        primaryButtonHref="/request-demo"
        secondaryButtonText="آشنایی با پلتفرم"
        secondaryButtonHref="/product"
      />
    </PublicLayout>
  );
}
