import { PublicLayout } from '@/components/common/PublicLayout';
import { HeroSection, FeatureGrid, CTASection } from '@/components/sections/PageSections';
import { buildMeta } from '@/lib/seo';
import Link from 'next/link';
import { DatabaseZap, Workflow, ShieldCheck } from 'lucide-react';

export const metadata = buildMeta({
  title: 'هوش مصنوعی در آریا',
  description: 'جایگاه هوش مصنوعی در پلتفرم آریا؛ زیرساخت فعلی، محدودیت‌ها و مسیر توسعه با نظارت انسانی.',
  canonical: '/ai-platform',
});

export default function AIPlatformPage() {
  return (
    <PublicLayout>
      <HeroSection
        eyebrow="هوش مصنوعی در آریا"
        title="هوش مصنوعی، در خدمت عملیات کسب‌وکار"
        description="ارزش آریا از مدیریت فرآیندها و اطلاعات آغاز می‌شود. هوش مصنوعی یک لایهٔ تکمیلی در مسیر توسعهٔ این بستر است؛ نه جایگزین مسئولیت مدیران و تصمیم‌گیران."
      >
        <Link href="/request-demo" className="btn-primary">درخواست دموی سازمانی</Link>
        <Link href="/product" className="btn-secondary">آشنایی با پلتفرم</Link>
      </HeroSection>

      {/* Core Capabilities */}
      <section className="section-shell">
        <div className="container-shell">
          <div className="mb-10 max-w-3xl">
            <div className="eyebrow mb-5">وضعیت فعلی</div>
            <h2 className="section-title">زیرساخت موجود؛ قابلیت‌های محدود</h2>
            <p className="mt-5 text-lg leading-8 text-muted-foreground">
              مدیریت تنظیمات ارائه‌دهنده و آزمون اتصال در پنل مدیریتی وجود دارد. در رجیستری فعلی، تنها تولید بردار متنی با OpenAI پیاده‌سازی شده است؛ استفاده از آن به تنظیمات، اعتبار اتصال و دسترسی محیط وابسته است. وجود این زیرساخت به معنای آماده‌بودن دستیار عمومی یا عامل خودمختار نیست.
            </p>
          </div>
          <FeatureGrid features={[
            { icon: <DatabaseZap className="h-6 w-6" />, title: 'زیرساخت بردار متنی', description: 'تبدیل متن به نمایش برداری، پایه‌ای فنی برای توسعهٔ کاربردهای بازیابی اطلاعات است؛ نه وعدهٔ یک محصول جست‌وجوی هوشمند آماده.' },
            { icon: <ShieldCheck className="h-6 w-6" />, title: 'تنظیمات با دسترسی مدیریتی', description: 'انتخاب مدل، تنظیم ارائه‌دهنده و آزمون اتصال از مسیر مدیریت انجام می‌شود؛ اطلاعات محرمانه در پاسخ خواندن تنظیمات بازگردانده نمی‌شوند.' },
            { icon: <Workflow className="h-6 w-6" />, title: 'گردش کار، مستقل از AI', description: 'گردش تأیید درخواست‌ها بر مبنای قواعد و دسترسی‌های ماژول‌ها کار می‌کند. این قابلیت را نباید با تصمیم‌گیری خودکار مدل زبانی یکی دانست.' },
          ]} />
        </div>
      </section>

      {/* Capability Deep Dive */}
      <section className="section-shell bg-surface/50">
        <div className="container-shell">
          <h2 className="section-title mb-10">مرز امروز و مسیر توسعه</h2>
          <div className="grid gap-6 md:grid-cols-3">
            {[
              ['موجود با محدودیت', 'تنظیم ارائه‌دهنده، آزمون اتصال و embedding برای OpenAI. فعال‌بودن هر محیط باید در همان محیط بررسی شود.'],
              ['هنوز آمادهٔ عرضه نیست', 'تولید متن در رجیستری فعلی فعال نیست. ارائه‌دهندگان دیگر نیز نباید صرفاً به دلیل وجود نامشان، قابل استفاده فرض شوند.'],
              ['مسیر توسعه، نه تعهد عرضه', 'دستیار اطلاعاتی، خلاصه‌سازی و پیشنهادهای تحلیلی می‌توانند موضوع ارزیابی بعدی باشند؛ دامنه و زمان عرضهٔ آن‌ها در این صفحه وعده داده نمی‌شود.'],
            ].map(([title, text]) => (
              <div key={title} className="card-panel p-8">
                <h3 className="text-lg font-semibold text-foreground">{title}</h3>
                <p className="mt-4 text-sm leading-8 text-muted-foreground">{text}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* How it works */}
      <section className="section-shell">
        <div className="container-shell max-w-4xl">
          <h2 className="section-title">از مسئلهٔ مشخص تا ارزیابی کنترل‌شده</h2>
          <ol className="mt-8 grid gap-4 sm:grid-cols-2">
            {['انتخاب یک مسئلهٔ محدود و داده‌های مجاز برای بررسی.', 'تعیین مسئول انسانی، سطح دسترسی و معیار پذیرش.', 'آزمون خروجی با دادهٔ آزمایشی و بررسی خطاها و هزینه.', 'تصمیم دربارهٔ استفاده پس از ارزیابی امنیت و کیفیت.'].map((text) => (
              <li key={text} className="card-panel p-6 text-sm leading-8 text-muted-foreground">{text}</li>
            ))}
          </ol>
        </div>
      </section>

      {/* Use Cases */}
      <section className="section-shell bg-surface/50">
        <div className="container-shell max-w-4xl">
          <h2 className="section-title">آنچه نباید از این نسخه انتظار داشت</h2>
          <p className="mt-5 text-lg leading-8 text-muted-foreground">اجرای خودمختار پرداخت، تصمیم‌گیری سراسری سازمان، پیش‌بینی تضمین‌شده و یادگیری مستمرِ خودکار به‌عنوان قابلیت آمادهٔ این نسخه ارائه نمی‌شوند. برای ارزیابی AI، ابتدا قابلیت قابل نمایش و محدودیت‌های آن را مشخص می‌کنیم.</p>
        </div>
      </section>
      <CTASection title="کاربرد مناسب سازمان شما کدام است؟" description="در جلسهٔ بررسی، زیرساخت موجود را از قابلیت‌های نیازمند توسعه جدا می‌کنیم و دامنهٔ ارزیابی را مشخص می‌کنیم." primaryButtonText="درخواست دموی سازمانی" primaryButtonHref="/request-demo" secondaryButtonText="عامل‌ها و نظارت انسانی" secondaryButtonHref="/ai-agents" />
    </PublicLayout>
  );
}
