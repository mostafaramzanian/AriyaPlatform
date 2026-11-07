import type { Metadata } from 'next';
import { PublicLayout } from '@/components/common/PublicLayout';
import { HeroSection, CTASection } from '@/components/sections/PageSections';
import { ContactForm } from '@/components/forms/ContactForm';

export const metadata: Metadata = {
  title: 'تماس با ما',
  description: 'برای گفتگو درباره پلتفرم یکپارچه کسب‌وکار، تناسب آن با سازمان شما و برنامه استقرار، با تیم آریا تماس بگیرید.',
};

/**
 * PHASE 8.1 — direct contact channels are CONFIGURATION, never template text.
 *
 * What was here before: `hello@aria.ai` and `+1 (234) 567-890`. Neither is a channel this
 * organisation publishes — one is a placeholder address on a domain nothing here owns, and the
 * other is a reserved-for-fiction North American number. A contact page that invents a telephone
 * number is worse than one that offers a form: a visitor who calls it reaches nobody and concludes
 * the product is abandoned.
 *
 * So each channel is rendered only when the operator has set it:
 *
 *   NEXT_PUBLIC_CONTACT_EMAIL   e.g. sales@<your-domain>
 *   NEXT_PUBLIC_CONTACT_PHONE   e.g. +98 21 0000 0000
 *   NEXT_PUBLIC_CONTACT_HOURS   e.g. شنبه تا چهارشنبه ۹:۰۰–۱۷:۰۰
 *
 * When none is set, the page says so and points at the form. That sentence is true, which is the
 * property the removed lines did not have.
 */
const contactEmail = process.env.NEXT_PUBLIC_CONTACT_EMAIL?.trim();
const contactPhone = process.env.NEXT_PUBLIC_CONTACT_PHONE?.trim();
const contactHours = process.env.NEXT_PUBLIC_CONTACT_HOURS?.trim();

export default function ContactPage() {
  const hasDirectChannel = Boolean(contactEmail || contactPhone || contactHours);

  return (
    <PublicLayout>
      <HeroSection
        eyebrow="تماس با ما"
        title="در مورد مدل عملیاتی خود گفتگو کنیم."
        description="چه در حال ارزیابی آمادگی هوش، تناسب پلتفرم یا یکپارچه‌سازی فنی باشید، تیم آریا آماده است تا گام بعدی را با شما بررسی کند."
      />

      <section className="section-shell">
        <div className="container-shell grid gap-8 lg:grid-cols-[1.05fr_0.95fr]">
          <div className="card-panel p-8 md:p-10">
            <div className="eyebrow mb-5">تماس</div>
            <h2 className="text-2xl font-semibold text-foreground">ارسال پیام به تیم آریا</h2>
            {/*
              PHASE 8.1: the static `<form>` that used to sit here had two `name` attributes, no
              action and no handler — a visitor's message was discarded by the browser and the page
              said nothing. `ContactForm` posts to `/api/contact`, whose handler stores the message in
              `core_db."Lead".notes` through the platform's public lead intake.
            */}
            <div className="mt-6">
              <ContactForm />
            </div>
          </div>

          <div className="card-panel p-8 md:p-10">
            <div className="eyebrow mb-5">اطلاعات تماس</div>
            <h2 className="text-2xl font-semibold text-foreground">یک گام عملی اول</h2>

            {hasDirectChannel ? (
              <div className="mt-6 space-y-5 text-sm text-muted-foreground">
                {contactEmail && (
                  <div>
                    <div className="font-semibold text-foreground">ایمیل</div>
                    <a
                      href={`mailto:${contactEmail}`}
                      className="mt-1 inline-block text-primary transition hover:underline"
                    >
                      {contactEmail}
                    </a>
                  </div>
                )}
                {contactPhone && (
                  <div>
                    <div className="font-semibold text-foreground">تلفن</div>
                    <a
                      href={`tel:${contactPhone.replace(/\s+/g, '')}`}
                      className="mt-1 inline-block text-primary transition hover:underline"
                    >
                      {contactPhone}
                    </a>
                  </div>
                )}
                {contactHours && (
                  <div>
                    <div className="font-semibold text-foreground">ساعت پاسخ‌گویی</div>
                    <p className="mt-1 leading-7">{contactHours}</p>
                  </div>
                )}
              </div>
            ) : (
              <div className="mt-6 space-y-4 text-sm leading-8 text-muted-foreground">
                <p>
                  نشانی ایمیل یا شمارهٔ تلفن مستقیم در این نسخه از سایت اعلام نشده است؛ بنابراین در این صفحه نمایش داده نمی‌شود.
                </p>
                <p>
                  لطفاً از فرم روبه‌رو پیام بگذارید. پیام شما در پلتفرم ثبت می‌شود و تیم آریا آن را بررسی می‌کند.
                </p>
              </div>
            )}
          </div>
        </div>
      </section>

      <CTASection
        title="برای گفتگوی تخصصی آماده‌اید؟"
        description="با یک دموی سفارشی شروع کنید و آریا را در برابر محیط عملیاتی خود ارزیابی کنید."
        primaryButtonText="رزرو دموی سازمانی"
        primaryButtonHref="/request-demo"
        secondaryButtonText="کاوش پلتفرم"
        secondaryButtonHref="/product"
      />
    </PublicLayout>
  );
}
