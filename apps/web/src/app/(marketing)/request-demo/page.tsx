import type { Metadata } from 'next';
import { PublicLayout } from '@/components/common/PublicLayout';
import { HeroSection } from '@/components/sections/PageSections';
import { BookDemoForm } from '@/components/forms/BookDemoForm';

export const metadata: Metadata = {
  title: 'درخواست دموی سازمانی',
  description: 'درخواستی برای دموی سفارشی با تیم آریا جهت ارزیابی پلتفرم در زمینهٔ سازمان شما ثبت کنید.',
};

export default function RequestDemoPage() {
  return (
    <PublicLayout>
      <HeroSection
        title="درخواست دموی سفارشی"
        description="چند جزئیات دربارهٔ سازمان خود ارائه دهید تا گفتگویی متمرکز دربارهٔ معماری، گردش کارها و فعال‌سازی هوش برنامه‌ریزی کنیم."
      />

      <section className="section-shell">
        <div className="container-shell max-w-4xl">
          <div className="grid gap-8 lg:grid-cols-[0.9fr_1.1fr]">
            <div className="card-panel p-8">
              <div className="eyebrow mb-5">انتظارات</div>
              <h2 className="text-2xl font-semibold text-foreground">ارزیابی متمرکز، نه معرفی کلی</h2>
              <p className="mt-4 text-sm leading-8 text-muted-foreground">
                دربارهٔ تناسب پلتفرم آریا با زمینهٔ کسب‌وکار شما، ملاحظات استقرار، مسیرهای یکپارچه‌سازی و نتایج عملیاتی کلیدی گفتگو خواهیم کرد.
              </p>
              <ul className="mt-6 space-y-3 text-sm text-muted-foreground">
                <li>• یک بررسی ساختارمند ۳۰–۴۵ دقیقه‌ای</li>
                <li>• بررسی سیستم‌ها و محدودیت‌های فعلی سازمان شما</li>
                <li>• توصیهٔ عملی برای گام بعدی</li>
              </ul>
            </div>

            {/*
              PHASE 8.1: this slot used to hold static markup — a `<form>` whose inputs had no `name`
              attributes and which had no action and no handler, so a visitor's answers were discarded
              by the browser and the page gave no sign of it. It now renders the project's existing
              `BookDemoForm`, which validates against `bookDemoFormSchema` and posts to
              `/api/book-demo`, whose handler forwards to the platform's public lead intake
              (`POST /api/v1/public/leads` → `core_db."Lead"`).
            */}
            <div className="card-panel p-8 md:p-10">
              <div className="eyebrow mb-5">فرم درخواست</div>
              <h2 className="text-2xl font-semibold text-foreground">اطلاعات سازمان شما</h2>
              <p className="mt-4 text-sm leading-8 text-muted-foreground">
                هر موردی که وارد می‌کنید در پلتفرم ثبت می‌شود تا گفتگو با زمینهٔ کافی آغاز شود. اگر موردی را نمی‌دانید، خالی بگذارید.
              </p>
              <div className="mt-6">
                <BookDemoForm />
              </div>
            </div>
          </div>
        </div>
      </section>
    </PublicLayout>
  );
}
