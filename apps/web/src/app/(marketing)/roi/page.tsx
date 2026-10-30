import type { Metadata } from 'next';
import Link from 'next/link';
import { PublicLayout } from '@/components/common/PublicLayout';
import { HeroSection, CTASection } from '@/components/sections/PageSections';
import { RoiCalculator } from '@/components/marketing/RoiCalculator';

/**
 * PHASE 8.3 — the ROI calculator page.
 *
 * WHAT IT SAYS, AND WHAT IT REFUSES TO SAY. It explains the calculation in the visitor's own terms
 * (effort, cost, rework, implementation) and it shows the result the API computed. It states no
 * expected percentage, no benchmark, no customer story and no response-time promise — those are the
 * kinds of sentences that turn an estimate into a misrepresentation, and the honesty gate
 * (`PublicPricingHonesty.spec.ts`) fails the build if one appears.
 *
 * IT REQUIRES NO ACCOUNT. §10 forbids asking a visitor to register for a calculation, and nothing on
 * this page does: the estimate is computed and returned in memory, and nothing is stored.
 */
export const metadata: Metadata = {
  title: 'محاسبهگر بازگشت سرمایه',
  description:
    'برآورد صرفهجویی عملیاتی و بازگشت سرمایه بر پایهٔ اعداد و فرضهای خودتان: ساعتهای صرفشده در فرایندهای دستی، هزینهٔ سامانههای فعلی، دوبارهکاری و هزینهٔ پیادهسازی.',
};

export default function RoiPage() {
  return (
    <PublicLayout>
      <HeroSection
        title="بازگشت سرمایه را با اعداد خودتان بسنجید"
        description="این محاسبهگر هیچ نرخ صرفهجویی از پیش تعیینشدهای ندارد. شما ساعتهای صرفشده، هزینهٔ ساعتی، هزینهٔ سامانههای فعلی و برآورد هزینهٔ پیادهسازی را وارد میکنید و نتیجه بر همان اساس محاسبه میشود."
      />

      <section className="section-shell">
        <div className="container-shell">
          <div className="mx-auto max-w-3xl text-center">
            <div className="eyebrow mb-5">چگونه محاسبه میشود</div>
            <h2 className="section-title">سه فرض، یک محاسبهٔ شفاف</h2>
            <p className="mt-5 text-lg leading-8 text-muted-foreground">
              صرفهجویی نیروی انسانی، هزینهٔ سامانههایی که واقعاً کنار میروند و کاهش دوبارهکاری، جدا از
              هزینههای یکباره و تکرارشونده محاسبه میشوند. سه سناریو (بدبینانه، انتظاری، خوشبینانه) فقط
              نرخ خودتان را با ضریبی مشخص بالا و پایین میبرند و همهٔ فرضها در نتیجه نمایش داده میشوند.
            </p>
          </div>
        </div>
      </section>

      <section className="section-shell">
        <div className="container-shell">
          <RoiCalculator />
        </div>
      </section>

      <section className="section-shell">
        <div className="container-shell">
          <div className="mx-auto max-w-3xl space-y-4 text-sm text-muted-foreground">
            <p>
              این صفحه هیچ اطلاعاتی را ذخیره نمیکند: محاسبه در همان درخواست انجام میشود و نتیجه فقط به
              شما نشان داده میشود.
            </p>
            <p>
              اگر هزینهٔ پیادهسازی مشخص نباشد، نتیجه بهصورت «برآورد صرفهجویی عملیاتی» ارائه میشود و
              درصد بازگشت سرمایه و دورهٔ بازگشت سرمایه نمایش داده نمیشود؛ هزینهٔ نامعلوم صفر فرض نمیشود.
            </p>
            <p>
              برای بررسی دقیقتر دامنهٔ پروژه و دریافت پیشنهاد تجاری، میتوانید{' '}
              <Link href="/request-demo" className="text-primary hover:underline">
                درخواست دموی سازمانی
              </Link>{' '}
              ثبت کنید.
            </p>
          </div>
        </div>
      </section>

      <CTASection
        title="گام بعدی: یک گفتوگوی کوتاه دربارهٔ دامنهٔ پروژه"
        description="پیشنهاد تجاری بر پایهٔ ماژولها، تعداد کاربران و دامنهٔ یکپارچهسازی تنظیم میشود — نه بر پایهٔ این برآورد."
        primaryButtonText="درخواست دموی سازمانی"
        primaryButtonHref="/request-demo"
        secondaryButtonText="تماس با ما"
        secondaryButtonHref="/contact"
      />
    </PublicLayout>
  );
}
