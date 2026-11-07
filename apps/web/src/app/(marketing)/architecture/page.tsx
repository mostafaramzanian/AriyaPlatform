import Link from 'next/link';
import { PublicLayout } from '@/components/common/PublicLayout';
import { HeroSection, FeatureGrid, CTASection } from '@/components/sections/PageSections';
import { buildMeta } from '@/lib/seo';
import { Lock, Shield, Eye, Network } from 'lucide-react';

export const metadata = buildMeta({ title: 'معماری و امنیت', description: 'هستهٔ مشترک، کنترل دسترسی، محدودهٔ سازمانی و ثبت رویداد در آریا؛ همراه با ملاحظات استقرار و ارزیابی امنیت.', canonical: '/architecture' });

export default function ArchitecturePage() {
  return (
    <PublicLayout>
      <HeroSection eyebrow="معماری و امنیت" title="معماری قابل بررسی، امنیت قابل ارزیابی" description="آریا از یک هستهٔ مشترک و ماژول‌های تخصصی تشکیل شده است. کنترل‌های نرم‌افزار، تنظیمات زیرساخت و تعهدهای عملیاتی باید جداگانه در محیط هدف بررسی شوند.">
        <Link href="/request-demo" className="btn-primary">درخواست دموی سازمانی</Link>
        <a href="#architecture-section" className="btn-secondary">بررسی کنترل‌ها</a>
      </HeroSection>
      <section className="section-shell">
        <div className="container-shell">
          <h2 className="section-title mb-10">بنیاد مشترک ماژول‌ها</h2>
          <FeatureGrid features={[
            { icon: <Network className="h-6 w-6" />, title: 'معماری ماژولار', description: 'حوزه‌های منابع انسانی، بازرگانی، انبار و دیگر بخش‌ها، API و مدل‌های تخصصی خود را در کنار خدمات هسته دارند. این ساختار به‌تنهایی تضمین استقرار مستقل همهٔ ماژول‌ها نیست.' },
            { icon: <Lock className="h-6 w-6" />, title: 'هویت و نشست', description: 'ورود، اعتبارسنجی توکن و مدیریت نشست در هسته قرار دارند. دسترسی به عملیات محافظت‌شده در سمت سرور بررسی می‌شود.' },
            { icon: <Shield className="h-6 w-6" />, title: 'نقش و محدودهٔ سازمانی', description: 'مجوزها و محدودیت‌های tenant در مسیرهای مربوط اعمال می‌شوند. ارزیابی جداسازی داده باید با سناریوی دسترسی هر ماژول انجام شود.' },
            { icon: <Eye className="h-6 w-6" />, title: 'ثبت رویدادهای مشخص', description: 'زیرساخت ثبت رویداد و تاریخچهٔ عملیات در بخش‌های مشخص وجود دارد؛ این به معنای ثبت همهٔ دسترسی‌ها یا ممیزی کامل و رسمی نیست.' },
          ]} />
        </div>
      </section>
      {/* Security Layers */}
      <section id="architecture-section" className="section-shell bg-surface/50">
        <div className="container-shell">
          <h2 className="section-title mb-10">کنترل‌های برنامه و مسئولیت زیرساخت</h2>
          <div className="grid gap-6 md:grid-cols-2">
            {[
              ['کنترل‌های برنامه', 'اعتبارسنجی ورودی، مجوزهای سمت سرور، محدودکردن دسترسی به فایل و دامنهٔ داده در سرویس‌ها پیاده‌سازی شده‌اند. پوشش و رفتار هر مسیر باید در آزمون همان نسخه بررسی شود.'],
              ['رمزگذاری و کلیدها', 'برای برخی اسرار اتصال، ذخیره‌سازی رمزگذاری‌شده وجود دارد. رمزگذاری کل پایگاه داده، دیسک، نسخهٔ پشتیبان و تنظیمات TLS به زیرساخت و پیکربندی محیط وابسته است.'],
              ['پشتیبان‌گیری و بازیابی', 'برنامهٔ پشتیبان‌گیری، نگهداری داده و آزمون بازیابی باید برای محیط مقصد مشخص شود. وجود کد یا تنظیمات استقرار، اثبات بازیابی موفق داده نیست.'],
              ['پایش و نگهداری', 'سلامت سرویس، خطاها و وضعیت اتصال‌ها بخشی از بررسی عملیاتی‌اند. سطح خدمت، زمان پاسخ و مسئول نگهداری فقط در توافق مشخص تعیین می‌شوند.'],
            ].map(([title, text]) => <div key={title} className="card-panel p-8"><h3 className="text-lg font-semibold text-foreground">{title}</h3><p className="mt-4 text-sm leading-8 text-muted-foreground">{text}</p></div>)}
          </div>
        </div>
      </section>
      {/* Deployment Options */}
      <section className="section-shell">
        <div className="container-shell max-w-4xl">
          <h2 className="section-title">استقرار بر اساس نیاز و ارزیابی فنی</h2>
          <p className="mt-5 text-lg leading-8 text-muted-foreground">انتخاب محیط میزبانی، شبکه، دامنه‌ها، پایگاه‌های داده و مسئولیت بهره‌برداری بخشی از طراحی استقرار است. امکان استقرار در زیرساخت سازمان یا محیط میزبانی‌شده باید با الزامات همان پروژه بررسی شود؛ این صفحه عرضهٔ سرویس ابری مدیریت‌شده یا کارکرد کاملاً آفلاین را تضمین نمی‌کند.</p>
        </div>
      </section>
      {/* API & Integration */}
      <section className="section-shell bg-surface/50">
        <div className="container-shell max-w-4xl">
          <h2 className="section-title">اتصال، با قرارداد مشخص</h2>
          <p className="mt-5 text-lg leading-8 text-muted-foreground">APIهای REST، قرارداد رویدادهای داخلی و اتصال n8n در بستر فعلی وجود دارند. استفادهٔ خارجی به احراز هویت، محدودهٔ مجاز، تنظیمات و آزمون سازگاری نیاز دارد؛ وجود API داخلی معادل انتشار SDK یا پرتال عمومی توسعه‌دهندگان نیست.</p>
          <Link href="/integrations" className="btn-secondary mt-6">روش‌ها و محدودیت‌های یکپارچه‌سازی</Link>
        </div>
      </section>
      {/* Governance Framework */}
      <section className="section-shell">
        <div className="container-shell max-w-4xl">
          <div className="card-panel p-8 md:p-10">
            <div className="eyebrow mb-5">شفافیت انطباق</div>
            <h2 className="section-title">کنترل فنی، جای گواهی رسمی نیست</h2>
            <p className="mt-5 text-lg leading-8 text-muted-foreground">در این صفحه ادعای برخورداری از گواهی رسمی امنیت یا انطباق مقرراتی مطرح نمی‌شود. نیازهای حقوقی، محل نگهداری داده، دامنهٔ ممیزی و شواهد مورد نیاز سازمان باید جداگانه بررسی و توافق شوند.</p>
          </div>
        </div>
      </section>
      <CTASection title="ارزیابی فنی را با سناریوی خودتان آغاز کنید" description="معماری، مرز دسترسی، داده‌های حساس و نیازهای استقرار را برای محیط سازمان شما بررسی کنیم." primaryButtonText="درخواست دموی سازمانی" primaryButtonHref="/request-demo" secondaryButtonText="گفت‌وگوی فنی" secondaryButtonHref="/contact" />
    </PublicLayout>
  );
}
