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
 * (`RoiCalculatorHonesty.spec.ts`) fails the build if one appears.
 *
 * IT REQUIRES NO ACCOUNT. §10 forbids asking a visitor to register for a calculation, and nothing on
 * this page does: the estimate is computed and returned in memory, and nothing is stored.
 */
export const metadata: Metadata = {
  title: 'بازده اقتصادی آریا',
  description:
    'برآورد صرفه‌جویی عملیاتی و بازگشت سرمایه بر پایهٔ اعداد و فرض‌های خودتان: ساعت‌های صرف‌شده در فرایند‌های دستی، هزینهٔ سامانه‌های فعلی، دوباره‌کاری و هزینهٔ پیاده‌سازی.',
};

export default function RoiPage() {
  return (
    <PublicLayout>
      <HeroSection
        eyebrow="برآورد صرفه‌جویی"
        title="برآورد بازده اقتصادی آریا برای سازمان شما"
        description="با وارد کردن اطلاعات تقریبی کسب‌وکار خود، میزان صرفه‌جویی در زمان و هزینه، کاهش دوباره‌کاری و بازده اقتصادی استفاده از پلتفرم آریا را برآورد کنید. این محاسبه به شما کمک می‌کند پیش از تصمیم‌گیری، تصویر روشن‌تری از منافع احتمالی یکپارچه‌سازی فرایندهای سازمانی داشته باشید."
      />

      <section className="section-shell pt-0">
        <div className="container-shell max-w-5xl">
          <RoiCalculator />

          <div className="mt-8 grid gap-4 text-sm text-muted-foreground sm:grid-cols-2">
            <p>
              این صفحه هیچ اطلاعاتی را ذخیره نمی‌کند: محاسبه در همان درخواست انجام می‌شود و نتیجه
              فقط به شما نشان داده می‌شود.
            </p>
            <p>
              اگر هزینهٔ پیاده‌سازی مشخص نباشد، نتیجه به‌صورت «برآورد صرفه‌جویی عملیاتی» ارائه
              می‌شود و درصد بازگشت سرمایه و دورهٔ بازگشت سرمایه نمایش داده نمی‌شود؛ هزینهٔ نامعلوم
              صفر فرض نمی‌شود.
            </p>
          </div>
          <p className="mt-4 text-sm text-muted-foreground">
            برای بررسی دقیق‌تر دامنهٔ پروژه و دریافت پیشنهاد تجاری، می‌توانید{' '}
            <Link href="/request-demo" className="text-primary hover:underline">
              درخواست دموی سازمانی
            </Link>{' '}
            ثبت کنید.
          </p>
        </div>
      </section>

      <CTASection
        title="گام بعدی: یک گفت‌وگوی کوتاه دربارهٔ دامنهٔ پروژه"
        description="پیشنهاد تجاری بر پایهٔ ماژول‌ها، تعداد کاربران و دامنهٔ یکپارچه‌سازی تنظیم می‌شود — نه بر پایهٔ این برآورد."
        primaryButtonText="درخواست دموی سازمانی"
        primaryButtonHref="/request-demo"
        secondaryButtonText="تماس با ما"
        secondaryButtonHref="/contact"
      />
    </PublicLayout>
  );
}
