import type { Metadata } from 'next';
import Link from 'next/link';
import { PublicLayout } from '@/components/common/PublicLayout';
import { HeroSection, CTASection } from '@/components/sections/PageSections';
import { Blocks, Workflow, DatabaseZap, ShieldCheck, Sparkles } from 'lucide-react';

export const metadata: Metadata = {
  title: 'پلتفرم',
  description: 'آریا را کشف کنید، پلتفرم عملیاتی هوش مصنوعی سازمانی برای سازمان های مدرن.',
};

const capabilities = [
  {
    icon: <Blocks className="h-6 w-6" />,
    title: 'هستهٔ مشترک',
    description:
      'هویت کاربران، ساختار سازمانی و خدمات مشترک، زمینهٔ فعالیت ماژول‌ها را فراهم می‌کنند.',
  },
  {
    icon: <Workflow className="h-6 w-6" />,
    title: 'گردش درخواست‌ها',
    description:
      'درخواست، تصمیم و تغییر وضعیت در فرآیندهای مشخص هر ماژول پیگیری می‌شوند؛ اختیار تصمیم با کاربر مجاز است.',
  },
  {
    icon: <DatabaseZap className="h-6 w-6" />,
    title: 'گزارش و شاخص',
    description:
      'گزارش‌های حوزه‌ای و شاخص‌های تعریف‌شده، وضعیت عملیات را در محدودهٔ دسترسی کاربر نشان می‌دهند.',
  },
  {
    icon: <ShieldCheck className="h-6 w-6" />,
    title: 'دسترسی و محدودهٔ داده',
    description:
      'نقش، مجوز و محدودهٔ سازمانی در سرویس‌ها بررسی می‌شوند. دامنهٔ هر ماژول باید در ارزیابی فنی روشن شود.',
  },
  {
    icon: <Sparkles className="h-6 w-6" />,
    title: 'توسعهٔ مرحله‌ای هوش مصنوعی',
    description:
      'زیرساخت محدود ارائه‌دهندهٔ AI وجود دارد؛ دستیار عمومی و عامل خودمختار هنوز قابلیت آمادهٔ عرضه نیستند.',
  },
];

/**
 * PHASE 8.7 — F-87-02 / R-1 / C-2. Two module families the release brief requires were absent from
 * every public page: HR and correspondence. The gap was in the COPY, not the product —
 * `apps/web/src/app/home/hr/**` and `apps/web/src/app/home/correspondence/**` both exist and are
 * wired, and the site never claimed otherwise; it simply did not name them, which reads as "the
 * platform does not do this". Each description is written from the routes that actually exist, so
 * the sentence cannot outrun the software.
 */
const moduleFamilies = [
  {
    id: 'hr',
    title: 'منابع انسانی',
    description:
      'برای تیم منابع انسانی و کارکنان: پروندهٔ پرسنلی، ساختار سازمانی، پست‌ها، حضور و غیاب، مرخصی و مأموریت. درخواست‌ها در مسیر تأیید مربوط پیگیری می‌شوند؛ حقوق و دستمزد کامل در این معرفی وعده داده نمی‌شود.',
  },
  {
    id: 'correspondence',
    title: 'مکاتبات و دبیرخانه',
    description:
      'برای دبیرخانه و کاربران سازمان: پیش‌نویس، ثبت و شماره‌گذاری، ارسال، ارجاع، بایگانی و جست‌وجوی نامه. پیوست‌ها و وضعیت نامه در محدودهٔ دسترسی گیرندگان و کاربران مجاز قرار می‌گیرند.',
  },
  {
    id: 'commerce',
    title: 'بازرگانی و خرید',
    description:
      'برای تیم خرید و تصمیم‌گیران: درخواست خرید و مراحل تصمیم، دریافت و مرجوعی در دامنهٔ پیاده‌سازی‌شده. ارتباط با انبار باید با سناریوی مورد نیاز و تنظیمات همان محیط ارزیابی شود.',
  },
  {
    id: 'inventory',
    title: 'انبار و موجودی',
    description:
      'برای مسئول انبار: کالا، انبار و محل نگهداری، موجودی، گردش کالا، رسید و حواله، انتقال و شمارش موجودی. هدف، پیگیری عملیات و تغییرات موجودی است؛ نه وعدهٔ بهینه‌سازی خودکار زنجیرهٔ تأمین.',
  },
  {
    id: 'production',
    title: 'ساختار محصول و تغییرات',
    description:
      'برای تیم مهندسی و تولید: فهرست مواد و اجزای محصول (BOM) و درخواست تغییر آن. برنامه‌ریزی جامع تولید یا زمان‌بندی خودکار کارخانه از این دامنه نتیجه گرفته نمی‌شود.',
  },
  {
    id: 'finance',
    title: 'درخواست و صدور چک',
    description:
      'برای تیم مالی و تأییدکنندگان: درخواست چک، پیگیری تصمیم و فرآیند صدور در محدودهٔ موجود. این قابلیت معادل دفتر کل، بستن حساب‌ها یا یک سامانهٔ حسابداری کامل نیست.',
  },
  {
    id: 'reporting',
    title: 'گزارش و شاخص‌های عملکرد',
    description:
      'برای مدیران و کاربران مجاز: گزارش‌های مشخص منابع انسانی، بازرگانی و مالی، به‌همراه شاخص‌های تعریف‌شده. هر گزارش از قرارداد و دادهٔ حوزهٔ خودش استفاده می‌کند؛ گزارش‌ساز عمومی وعده داده نمی‌شود.',
  },
  {
    id: 'information',
    title: 'اطلاعات و همکاری سازمانی',
    description:
      'پیام‌ها و گفتگوها، اطلاعیه‌ها، تقویم و پیوست‌های مجاز، همکاری روزانه را پشتیبانی می‌کنند. مدیریت پیوست و بایگانی نامه را نباید سامانهٔ جامع مدیریت اسناد با همهٔ قابلیت‌های نسخه‌بندی دانست.',
  },
];

/** The rest of the families, named without adding a claim the site does not already make. */
const otherFamilies = [
  'CRM: در مسیر توسعه؛ آمادهٔ عرضه تأیید نشده است',
  'عامل‌های AI: در مسیر توسعه',
  'دامنهٔ فعال هر ماژول: وابسته به نسخه و مجوز محیط',
];

export default function ProductPage() {
  return (
    <PublicLayout>
      <HeroSection
        eyebrow="پلتفرم یکپارچه کسب‌وکار"
        title="یک بستر مشترک برای عملیات، اطلاعات و فرآیندها"
        description="آریا پلتفرم یکپارچه کسب‌وکار است: حوزه‌های عملیاتی را در کنار هویت، دسترسی و گردش درخواست‌ها قرار می‌دهد. دامنهٔ هر حوزه در ادامه مشخص شده است تا نیاز سازمان را با قابلیت واقعی مقایسه کنید."
      >
        <div className="flex justify-center">
          <Link href="/request-demo" className="btn-primary">
            درخواست دموی سازمانی
          </Link>
        </div>
      </HeroSection>

      <section className="section-shell">
        <div className="container-shell">
          <div className="grid gap-10 lg:grid-cols-[0.95fr_1.05fr] lg:items-center">
            <div>
              <div className="eyebrow mb-5">اصول پلتفرم</div>
              <h2 className="section-title">ماژول‌های تخصصی، خدمات مشترک</h2>
              <p className="mt-5 text-lg leading-8 text-muted-foreground">
                کاربر با یک هویت وارد می‌شود و بر اساس نقش، مجوز و محدودهٔ سازمان خود به عملیات
                دسترسی می‌گیرد. داده و قواعد تخصصی هر حوزه در همان ماژول مدیریت می‌شوند.
              </p>
            </div>
            <div className="card-panel p-8 md:p-10">
              <div className="grid gap-4 md:grid-cols-2">
                {capabilities.map((item) => (
                  <div
                    key={item.title}
                    className="rounded-2xl border border-border/70 bg-surface p-5"
                  >
                    <div className="mb-3 inline-flex rounded-2xl bg-surface-muted p-3 text-primary">
                      {item.icon}
                    </div>
                    <h3 className="text-base font-semibold text-foreground">{item.title}</h3>
                    <p className="mt-2 text-sm leading-7 text-muted-foreground">
                      {item.description}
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
          <div className="mb-12 max-w-3xl">
            <div className="eyebrow mb-5">خانواده‌های ماژول</div>
            <h2 className="section-title">پوشش ماژول‌های سازمانی</h2>
            <p className="mt-5 text-lg leading-8 text-muted-foreground">
              این حوزه‌ها در کد فعلی مسیر و سرویس دارند؛ آمادگی استقرار و قابلیت فعال هر محیط باید
              در دمو و آزمون پذیرش همان نسخه بررسی شود. وجود کد به‌تنهایی تضمین عرضهٔ همهٔ قابلیت‌ها
              نیست.
            </p>
          </div>
          <div className="grid gap-6 md:grid-cols-2">
            {moduleFamilies.map((item) => (
              <div key={item.title} id={item.id} className="card-panel scroll-mt-24 p-8">
                <h3 className="text-lg font-semibold text-foreground">{item.title}</h3>
                <p className="mt-3 text-sm leading-7 text-muted-foreground">{item.description}</p>
              </div>
            ))}
          </div>
          <div className="mt-8 flex flex-wrap gap-3">
            {otherFamilies.map((item) => (
              <span
                key={item}
                className="rounded-full border border-border/70 bg-surface px-4 py-2 text-sm text-muted-foreground"
              >
                {item}
              </span>
            ))}
          </div>
        </div>
      </section>

      <section className="section-shell border-y border-border/70 bg-surface-muted/60">
        <div className="container-shell">
          <div className="card-panel p-8 md:p-12">
            <div className="grid gap-8 lg:grid-cols-[1fr_1.1fr] lg:items-center">
              <div>
                <div className="eyebrow mb-5">برای سازمان‌های مدرن</div>
                <h2 className="section-title">ساخته‌شده برای پذیرش عملی</h2>
                <p className="mt-5 text-lg leading-8 text-muted-foreground">
                  برای مثال، در درخواست مرخصی، کارمند درخواست را ثبت می‌کند، تصمیم‌گیر مجاز آن را
                  بررسی می‌کند و وضعیت در کارتابل و گزارش مرتبط پیگیری می‌شود. این یک سناریوی قابل
                  ارزیابی است؛ اتصال میان حوزه‌های دیگر نیز باید با فرآیند مشخص آزموده شود.
                </p>
              </div>
              <div className="rounded-[1.5rem] border border-border/70 bg-surface p-8">
                <ul className="space-y-4 text-sm text-muted-foreground">
                  <li className="flex items-start gap-3">
                    <span className="mt-1 h-2.5 w-2.5 rounded-full bg-primary" /> یک فرآیند و
                    نقش‌های درگیر آن را برای ارزیابی انتخاب کنید.
                  </li>
                  <li className="flex items-start gap-3">
                    <span className="mt-1 h-2.5 w-2.5 rounded-full bg-primary" /> دادهٔ ورودی، تصمیم
                    مورد نیاز و خروجی گزارش را مشخص کنید.
                  </li>
                  <li className="flex items-start gap-3">
                    <span className="mt-1 h-2.5 w-2.5 rounded-full bg-primary" /> نیاز به اتصال،
                    مهاجرت داده و توسعهٔ تکمیلی را جداگانه بسنجید.
                  </li>
                </ul>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Related Pages */}
      <section className="section-shell bg-surface/50">
        <div className="container-shell">
          <h2 className="section-title mb-14 text-center">کاوش بیشتر</h2>
          <div className="grid gap-6 md:grid-cols-3">
            {[
              {
                title: 'پلتفرم هوش مصنوعی',
                description: 'زیرساخت فعلی و حدود کاربردهای هوش مصنوعی در آریا.',
                href: '/ai-platform',
              },
              {
                title: 'عوامل هوش مصنوعی',
                description: 'تمایز گردش کار موجود از عامل‌های هوشمند در مسیر توسعه.',
                href: '/ai-agents',
              },
              {
                title: 'معماری و امنیت',
                description: 'هستهٔ ماژولار، کنترل دسترسی و ملاحظات ارزیابی امنیت.',
                href: '/architecture',
              },
            ].map((item, index) => (
              <Link
                key={index}
                href={item.href}
                className="card-panel p-6 group transition hover:shadow-soft hover:-translate-y-1"
              >
                <h3 className="text-lg font-semibold text-foreground group-hover:text-accent">
                  {item.title}
                </h3>
                <p className="mt-2 text-sm text-muted-foreground">{item.description}</p>
                <div className="mt-4 text-accent font-medium text-sm">← بیشتر بیاموزید</div>
              </Link>
            ))}
          </div>
        </div>
      </section>

      <CTASection
        title="درک کنید که چگونه آریا می‌تواند با محیط شما تطابق داشته باشد."
        description="با یک گفتگوی متمرکز شروع کنید تا معماری، یکپارچگی و اولویت‌های عملیاتی را بررسی کنید."
        primaryButtonText="درخواست دموی سازمانی"
        primaryButtonHref="/request-demo"
        secondaryButtonText="تماس با تیم"
        secondaryButtonHref="/contact"
      />
    </PublicLayout>
  );
}
