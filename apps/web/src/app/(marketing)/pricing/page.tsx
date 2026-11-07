import type { Metadata } from 'next';
import Link from 'next/link';
import { PublicLayout } from '@/components/common/PublicLayout';
import { HeroSection, CTASection } from '@/components/sections/PageSections';
import {
  PUBLIC_COMMERCIAL_MODELS,
  PUBLIC_PRICING_ENABLED,
  PUBLIC_PRICING_PROFILES,
  PUBLIC_PRICING_TIERS,
  type BillingInterval,
} from '@/lib/public-pricing';

/**
 * PHASE 8.1 — rebuilt, because what was here was not true.
 *
 * The removed page showed `$99` and `$299` per month, "کاربران نامحدود", "تمام ماژول‌ها", "تضمین
 * SLA", and an English FAQ promising a 20% annual discount, a 14-day free trial with full access and
 * acceptance of credit cards — none of which is a commercial fact of this product. Its buttons were
 * `<button>` elements with no handler, so they did nothing either.
 *
 * This page states what is decided and verifiable: the commercial MODELS Aria offers and the shape
 * of each offering, with price expressed as scope ("what has to be settled") rather than as a figure
 * nobody approved. Amounts appear here only from `@/lib/public-pricing`, which is empty and disabled
 * until a verified price list exists — and `PublicPricingHonesty.spec.ts` fails while that is true
 * and a figure is nonetheless present.
 *
 * (The removed page is recoverable: `git show ec2a64a6f55762e963450882550f2e4fc3277242`.)
 */
export const metadata: Metadata = {
  title: 'تعرفه‌ها و مدل تجاری',
  description:
    'مدل تجاری آریا: لایسنس دائمی، اشتراک یا ترکیبی. برآورد هزینه بر اساس ماژول‌ها، تعداد کاربران و دامنهٔ پیاده‌سازی تعیین می‌شود.',
};

const INTERVAL_LABELS: Record<BillingInterval, string> = {
  monthly: 'ماهانه',
  annual: 'سالانه',
  'one-time': 'یک‌باره',
};

const pricingPublished = PUBLIC_PRICING_ENABLED && PUBLIC_PRICING_TIERS.length > 0;

export default function PricingPage() {
  return (
    <PublicLayout>
      <HeroSection
        eyebrow="هزینه و دامنه"
        title="هزینه بر اساس دامنهٔ شما تعیین می‌شود"
        description="دامنهٔ پیاده‌سازی — ماژول‌ها، تعداد کاربران، یکپارچه‌سازی‌ها و آموزش — تعیین‌کنندهٔ هزینه است. در این صفحه مدل تجاری و شکل هر گزینه را می‌بینید و سپس برآورد اختصاصی سازمان خود را درخواست می‌کنید."
      />

      <section className="section-shell">
        <div className="container-shell">
          <div className="mx-auto max-w-3xl text-center">
            <div className="eyebrow mb-5">مدل تجاری</div>
            <h2 className="section-title">سه مدل، یک پلتفرم</h2>
            <p className="mt-5 text-lg leading-8 text-muted-foreground">
              هر سازمانی یکی از این سه مدل را انتخاب نمی‌کند؛ می‌تواند بخش‌های مختلف خود را با مدل‌های مختلف بپوشاند.
            </p>
          </div>

          <div className="mt-12 grid gap-6 md:grid-cols-3">
            {PUBLIC_COMMERCIAL_MODELS.map((model) => (
              <div key={model.code} className="card-panel p-8">
                <h3 className="text-xl font-semibold text-foreground">{model.name}</h3>
                <p className="mt-3 text-sm leading-7 text-muted-foreground">{model.description}</p>
                <ul className="mt-6 space-y-2 text-sm text-muted-foreground">
                  {model.components.map((component) => (
                    <li key={component}>• {component}</li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section className="section-shell bg-muted/30">
        <div className="container-shell">
          <div className="mx-auto max-w-3xl text-center">
            <div className="eyebrow mb-5">دامنهٔ عرضه</div>
            <h2 className="section-title">هر گزینه برای چه سازمانی مناسب است</h2>
          </div>

          <div className="mt-12 grid gap-6 md:grid-cols-3">
            {PUBLIC_PRICING_PROFILES.map((profile) => (
              <div key={profile.code} className="card-panel flex flex-col p-8">
                <h3 className="text-xl font-semibold text-foreground">{profile.name}</h3>
                <p className="mt-3 text-sm leading-7 text-muted-foreground">{profile.fits}</p>

                <div className="mt-6">
                  <div className="text-sm font-semibold text-foreground">شامل</div>
                  <ul className="mt-2 space-y-2 text-sm text-muted-foreground">
                    {profile.included.map((item) => (
                      <li key={item}>• {item}</li>
                    ))}
                  </ul>
                </div>

                <div className="mt-6">
                  <div className="text-sm font-semibold text-foreground">برای قیمت‌گذاری باید مشخص شود</div>
                  <ul className="mt-2 space-y-2 text-sm text-muted-foreground">
                    {profile.scopeNotes.map((note) => (
                      <li key={note}>• {note}</li>
                    ))}
                  </ul>
                </div>

                <div className="mt-8 border-t border-border pt-6">
                  <div className="text-sm text-muted-foreground">
                    قیمت: پس از تعیین دامنه و بر اساس مدل تجاری انتخابی
                  </div>
                  <Link href="/request-demo" className="btn-primary mt-4 inline-block">
                    درخواست برآورد
                  </Link>
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>
      {pricingPublished ? (
        <section className="section-shell">
          <div className="container-shell">
            <div className="mx-auto max-w-3xl text-center">
              <div className="eyebrow mb-5">تعرفهٔ منتشر‌شده</div>
              <h2 className="section-title">تعرفه‌های جاری</h2>
            </div>
            <div className="mt-12 grid gap-6 md:grid-cols-3">
              {PUBLIC_PRICING_TIERS.map((tier) => (
                <div key={tier.code} className="card-panel p-8">
                  <h3 className="text-xl font-semibold text-foreground">{tier.name}</h3>
                  <p className="mt-3 text-sm leading-7 text-muted-foreground">{tier.description}</p>
                  <div className="mt-6 text-2xl font-semibold text-foreground">
                    {(tier.amountMinor / 100).toLocaleString('fa-IR')} {tier.currency}
                    <span className="ms-2 text-sm font-normal text-muted-foreground">
                      {INTERVAL_LABELS[tier.billingInterval]}
                    </span>
                  </div>
                  <ul className="mt-6 space-y-2 text-sm text-muted-foreground">
                    {tier.features.map((feature) => (
                      <li key={feature}>• {feature}</li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          </div>
        </section>
      ) : (
        <section className="section-shell">
          <div className="container-shell max-w-3xl">
            <div className="card-panel p-8 md:p-10">
              <div className="eyebrow mb-5">شفافیت</div>
              <h2 className="text-2xl font-semibold text-foreground">چرا روی این صفحه عددی نوشته نشده است؟</h2>
              <p className="mt-4 text-sm leading-8 text-muted-foreground">
                تعرفهٔ نهایی به ترکیب ماژول‌ها، تعداد کاربران، تعداد واحد‌ها و شعبه‌ها، دامنهٔ یکپارچه‌سازی، مهاجرت داده و سطح پشتیبانی وابسته است.
                تا زمانی که این دامنه مشخص نشود، هر عددی روی این صفحه فقط یک حدس است — و حدس، مبنای تصمیم خرید نیست.
              </p>
              <p className="mt-4 text-sm leading-8 text-muted-foreground">
                اگر قرار است تعرفهٔ عمومی منتشر شود، ابتدا باید توسط تیم تجاری تأیید و سپس در همین صفحه منتشر شود؛ در آن حالت، همان فهرست تأیید‌شده جای این توضیح را می‌گیرد.
              </p>
              <div className="mt-8 flex flex-col gap-3 sm:flex-row">
                <Link href="/request-demo" className="btn-primary">
                  درخواست برآورد و پیش‌فاکتور
                </Link>
                <Link href="/contact" className="btn-secondary">
                  گفتگو با تیم آریا
                </Link>
              </div>
            </div>
          </div>
        </section>
      )}

      <section className="section-shell">
        <div className="container-shell max-w-3xl">
          <div className="eyebrow mb-5">پرسش‌های متداول</div>
          <h2 className="section-title">پرسش‌هایی که پیش از درخواست برآورد مطرح می‌شود</h2>

          <div className="mt-8 space-y-4">
            <div className="card-panel p-6">
              <h3 className="font-semibold text-foreground">می‌توانم فقط بخشی از ماژول‌ها را بگیرم؟</h3>
              <p className="mt-2 text-sm leading-7 text-muted-foreground">
                دامنهٔ عرضه بر اساس ماژول تعریف می‌شود. اگر بین دو ماژول وابستگی لازم باشد، همان وابستگی در برآورد به شما گفته می‌شود.
              </p>
            </div>
            <div className="card-panel p-6">
              <h3 className="font-semibold text-foreground">برآورد چطور به پیش‌فاکتور تبدیل می‌شود؟</h3>
              <p className="mt-2 text-sm leading-7 text-muted-foreground">
                برآورد ابتدا به‌صورت داخلی بررسی و تأیید می‌شود و سپس سند برای شما صادر می‌شود؛ تا آن مرحله، عدد‌ها برآورد هستند و نه تعهد قابل پرداخت.
              </p>
            </div>
            <div className="card-panel p-6">
              <h3 className="font-semibold text-foreground">هزینهٔ پیاده‌سازی و آموزش در کدام بخش می‌آید؟</h3>
              <p className="mt-2 text-sm leading-7 text-muted-foreground">
                به‌صورت جداگانه و در کنار هزینهٔ استفاده از پلتفرم. این تفکیک باعث می‌شود بدانید چه بخشی یک‌بار پرداخت می‌شود و چه بخشی دوره‌ای است.
              </p>
            </div>
          </div>
        </div>
      </section>

      <CTASection
        title="برآورد سازمان خود را درخواست کنید"
        description="دامنهٔ موردنیاز را در فرم درخواست دمو بنویسید تا برآورد بر اساس واقعیت سازمان شما تهیه شود."
        primaryButtonText="درخواست دمو و برآورد"
        primaryButtonHref="/request-demo"
        secondaryButtonText="تماس با تیم آریا"
        secondaryButtonHref="/contact"
      />
    </PublicLayout>
  );
}
