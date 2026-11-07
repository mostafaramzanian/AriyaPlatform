import type { Metadata } from 'next';
import { PublicLayout } from '@/components/common/PublicLayout';
import { HeroSection } from '@/components/sections/PageSections';
import { BookDemoForm } from '@/components/forms/BookDemoForm';

export const metadata: Metadata = {
  title: 'درخواست دموی سازمانی',
  description:
    'درخواستی برای دموی سفارشی با تیم آریا جهت ارزیابی پلتفرم در زمینهٔ سازمان شما ثبت کنید.',
};

const DEMO_STEPS = [
  {
    title: 'شناخت سازمان',
    description: 'آشنایی با حوزهٔ فعالیت، ساختار و فرایندهای کلیدی سازمان شما.',
  },
  {
    title: 'بررسی قابلیت‌های مرتبط آریا',
    description: 'نمایش بخش‌هایی از پلتفرم که با نیازها و اولویت‌های شما تناسب دارند.',
  },
  {
    title: 'بررسی یکپارچگی فرایندها',
    description: 'بررسی ارتباط میان اطلاعات، گردش کارها و بخش‌های مختلف سازمان.',
  },
  {
    title: 'بررسی مسیر استقرار',
    description: 'گفتگو دربارهٔ نیازهای اجرایی، ملاحظات و گام‌های بعدی.',
  },
];

export default function RequestDemoPage() {
  return (
    <PublicLayout>
      <HeroSection
        eyebrow="درخواست دمو"
        title="درخواست دموی سازمانی آریا"
        description="اطلاعات سازمان خود را ثبت کنید تا جلسه‌ای متناسب با نیازها، ساختار و فرایندهای کسب‌وکار شما برنامه‌ریزی شود."
      />

      <section className="section-shell pt-0">
        <div className="container-shell max-w-6xl">
          <div className="grid items-start gap-6 lg:grid-cols-[0.85fr_1.15fr]">
            <div className="card-panel order-2 p-8 lg:order-1">
              <div className="eyebrow mb-5">فرایند جلسه</div>
              <h2 className="text-2xl font-semibold text-foreground">
                دموی متناسب با نیاز سازمان شما
              </h2>
              <p className="mt-4 text-sm leading-8 text-muted-foreground">
                در این جلسه، بخش‌های مرتبط پلتفرم آریا را بر اساس ساختار، فرایندها و اولویت‌های
                سازمان شما بررسی می‌کنیم.
              </p>

              <h3 className="mt-8 text-base font-semibold text-foreground">
                در جلسهٔ دمو چه چیزی بررسی می‌شود؟
              </h3>
              <ol className="mt-5 space-y-5">
                {DEMO_STEPS.map((step, index) => (
                  <li key={step.title} className="flex items-start gap-4">
                    <span
                      aria-hidden="true"
                      className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-primary/40 bg-primary/10 text-sm font-semibold text-primary"
                    >
                      {(index + 1).toLocaleString('fa-IR')}
                    </span>
                    <div className="border-b border-border/60 pb-5 last:border-b-0 last:pb-0">
                      <div className="text-sm font-semibold text-foreground">{step.title}</div>
                      <p className="mt-1 text-sm leading-7 text-muted-foreground">
                        {step.description}
                      </p>
                    </div>
                  </li>
                ))}
              </ol>

              <div className="mt-7 rounded-xl border border-border/70 bg-surface-muted/60 px-4 py-3 text-sm font-medium text-foreground">
                زمان پیشنهادی جلسه: ۳۰ تا ۴۵ دقیقه
              </div>
            </div>

            {/*
              PHASE 8.1: this slot used to hold static markup — a `<form>` whose inputs had no `name`
              attributes and which had no action and no handler, so a visitor's answers were discarded
              by the browser and the page gave no sign of it. It now renders the project's existing
              `BookDemoForm`, which validates against `bookDemoFormSchema` and posts to
              `/api/book-demo`, whose handler forwards to the platform's public lead intake
              (`POST /api/v1/public/leads` → `core_db."Lead"`).
            */}
            <div className="card-panel order-1 p-8 md:p-10 lg:order-2">
              <div className="eyebrow mb-5">فرم درخواست</div>
              <h2 className="text-2xl font-semibold text-foreground">اطلاعات سازمان شما</h2>
              <p className="mt-4 text-sm leading-8 text-muted-foreground">
                با چند اطلاعات ساده دربارهٔ سازمانتان، به ما کمک کنید جلسهٔ دمو را متناسب با نیازهای
                واقعی شما آماده کنیم.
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
