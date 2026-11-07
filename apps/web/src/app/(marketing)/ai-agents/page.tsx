import Link from 'next/link';
import { PublicLayout } from '@/components/common/PublicLayout';
import { HeroSection, FeatureGrid, CTASection } from '@/components/sections/PageSections';
import { buildMeta } from '@/lib/seo';
import { Shield, Workflow, Eye } from 'lucide-react';

export const metadata = buildMeta({
  title: 'عامل‌ها و خودکارسازی',
  description: 'تفاوت گردش کار موجود با عامل‌های هوش مصنوعی در مسیر توسعه؛ مرز اختیار، نظارت انسانی و ارزیابی عملکرد.',
  canonical: '/ai-agents',
});

export default function AIAgentsPage() {
  return (
    <PublicLayout>
      <HeroSection eyebrow="خودکارسازی سازمانی" title="خودکارسازی با اختیار مشخص" description="گردش کارهای آریا درخواست‌ها را در مسیرهای تعریف‌شده پیش می‌برند. عامل هوش مصنوعیِ خودمختار، محصول آمادهٔ این نسخه نیست؛ توسعهٔ آن باید با اختیار محدود و نظارت انسانی همراه باشد.">
        <Link href="/request-demo" className="btn-primary">درخواست دموی سازمانی</Link>
        <Link href="/ai-platform" className="btn-secondary">وضعیت هوش مصنوعی در آریا</Link>
      </HeroSection>
      {/* What are agents */}
      <section className="section-shell">
        <div className="container-shell max-w-4xl">
          <div className="eyebrow mb-5">تمایز مهم</div>
          <h2 className="section-title">گردش کار با عامل خودمختار یکی نیست</h2>
          <p className="mt-5 text-lg leading-8 text-muted-foreground">در گردش کار، وضعیت درخواست و اختیار تصمیم‌گیر بر اساس قواعد ماژول مشخص می‌شود. در عامل مبتنی بر مدل، تولید پیشنهاد یا انتخاب اقدام به ارزیابی‌های بیشتری نیاز دارد. مسیرهای تأیید فعلی آریا، شاهدی بر وجود عامل تصمیم‌گیر خودمختار نیستند.</p>
        </div>
      </section>
      {/* Capabilities */}
      <section className="section-shell bg-surface/50">
        <div className="container-shell">
          <h2 className="section-title mb-10">آنچه در بستر فعلی وجود دارد</h2>
          <FeatureGrid features={[
            { icon: <Workflow className="h-6 w-6" />, title: 'گردش درخواست و تأیید', description: 'فرآیندهای مشخص در منابع انسانی، بازرگانی و درخواست چک، با وضعیت و تصمیم‌گیر مجاز پیگیری می‌شوند.' },
            { icon: <Shield className="h-6 w-6" />, title: 'دسترسی کنترل‌شده', description: 'دسترسی به عملیات از نقش‌ها، مجوزها و محدودهٔ سازمانی اثر می‌گیرد؛ خودکارسازی نباید این مرزها را دور بزند.' },
            { icon: <Eye className="h-6 w-6" />, title: 'پیگیری اجراهای اتصال', description: 'زیرساخت اتصال n8n دارای وضعیت اجرا و آزمون اتصال است. دسترس‌پذیری آن به پیکربندی و فعال‌سازی محیط وابسته است.' },
          ]} />
        </div>
      </section>
      {/* Types of Agents */}
      <section className="section-shell">
        <div className="container-shell max-w-4xl">
          <h2 className="section-title">عامل‌های پیشنهادی؛ در مسیر توسعه</h2>
          <p className="mt-5 text-lg leading-8 text-muted-foreground">خلاصه‌سازی اطلاعات، تهیهٔ پیشنهاد و کمک به پیگیری کارها، حوزه‌های قابل بررسی برای توسعه‌اند. یادگیری خودکار از نتایج، تصمیم‌گیری بدون تأیید و هماهنگی خودمختار همهٔ سامانه‌ها در نسخهٔ فعلی تأیید نشده‌اند و به‌عنوان قابلیت قابل خرید معرفی نمی‌شوند.</p>
        </div>
      </section>
      {/* Agent Lifecycle */}
      <section className="section-shell bg-surface/50">
        <div className="container-shell">
          <h2 className="section-title mb-10">چرخهٔ پیشنهادی ارزیابی عامل</h2>
          <div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-4">
            {[
              ['تعریف', 'مسئله، ورودی مجاز و خروجی مورد انتظار تعیین شود.'],
              ['محدودسازی', 'اختیار اقدام و تأیید انسانی پیش از اجرا مشخص شود.'],
              ['آزمون', 'دقت، خطا، هزینه و رفتار نامطمئن با دادهٔ آزمایشی سنجیده شود.'],
              ['نظارت', 'مسئول بازبینی، امکان توقف و شواهد اجرا تعریف شود.'],
            ].map(([title, description]) => <div key={title} className="card-panel p-6"><h3 className="font-semibold text-foreground">{title}</h3><p className="mt-3 text-sm leading-8 text-muted-foreground">{description}</p></div>)}
          </div>
        </div>
      </section>
      {/* Use Cases */}
      <section className="section-shell">
        <div className="container-shell max-w-4xl">
          <h2 className="section-title">از یک فرآیند قابل نمایش شروع کنید</h2>
          <p className="mt-5 text-lg leading-8 text-muted-foreground">برای نمونه، مسیر درخواست مرخصی یا تأیید خرید را بررسی کنید: چه کسی درخواست را می‌بیند، چه کسی تصمیم می‌گیرد و وضعیت چگونه پیگیری می‌شود. هر پیشنهاد AI برای این مسیر باید جداگانه ارزیابی شود؛ نه اینکه جای اختیار واقعی کاربران بنشیند.</p>
        </div>
      </section>
      <CTASection title="دامنهٔ خودکارسازی را روشن کنیم" description="فرآیند موجود، نیاز به اتصال و بخش‌های نیازمند توسعه را در یک بررسی مشخص از هم جدا می‌کنیم." primaryButtonText="درخواست دموی سازمانی" primaryButtonHref="/request-demo" secondaryButtonText="روش‌های اتصال" secondaryButtonHref="/integrations" />
    </PublicLayout>
  );
}
