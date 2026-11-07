import Link from 'next/link';
import AriaEcosystemVisual from './AriaEcosystemVisual';

export default function AriaHero() {
  return (
    <section
      dir="rtl"
      className="relative overflow-hidden border-b border-border/70 bg-[radial-gradient(circle_at_top,_rgba(37,99,235,0.22),_transparent_62%)] py-12 sm:py-16 lg:py-20"
    >
      <div className="container-shell">
        <div className="grid gap-8 lg:grid-cols-2 lg:items-center">
          <div className="order-2 lg:order-1 text-right">
            <div className="eyebrow mb-4">پلتفرم یکپارچه کسب‌وکار</div>
            <h1 className="text-3xl sm:text-4xl lg:text-5xl font-semibold leading-[1.35] sm:leading-[1.3] text-foreground">
              مدیریت یکپارچهٔ عملیات، اطلاعات و فرآیندهای سازمان
            </h1>
            <p className="mt-4 max-w-xl text-lg leading-7 text-muted-foreground">
              آریا به سازمان‌ها کمک می‌کند فرآیندهای کسب‌وکار، منابع انسانی، مکاتبات و گزارش‌های
              عملیاتی را در بستری واحد مدیریت کنند؛ با امکان توسعهٔ گردش کار و بهره‌گیری تدریجی از
              قابلیت‌های هوشمند.
            </p>

            <div className="mt-8 flex justify-end gap-4">
              <Link href="/request-demo" className="btn-primary">
                درخواست دموی سازمانی
              </Link>
              <Link href="/product" className="btn-secondary">
                آشنایی با پلتفرم
              </Link>
            </div>
          </div>

          <div className="order-1 lg:order-2 flex justify-center lg:justify-start">
            <div className="relative w-full max-w-[680px]">
              <AriaEcosystemVisual className="w-full" />
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
