import type { Metadata } from 'next';
import Link from 'next/link';
import { PublicLayout } from '@/components/common/PublicLayout';

export const metadata: Metadata = {
  title: 'ثبت‌نام',
  description: 'ایجاد یک حساب جدید پلتفرم آریا.',
};

export default function RegisterPage() {
  return (
    <PublicLayout>
      <section className="py-20 md:py-32">
        <div className="container mx-auto px-4 max-w-sm">
          <div className="text-center mb-8">
            <h1 className="text-3xl font-bold mb-2">ایجاد حساب</h1>
            <p className="text-muted-foreground">همین امروز با پلتفرم آریا شروع کنید</p>
          </div>

          <form className="space-y-6">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="block text-sm font-medium mb-2">نام</label>
                <input
                  type="text"
                  required
                  className="w-full rounded-md border border-border bg-background px-4 py-2 focus:outline-none focus:ring-2 focus:ring-primary"
                  placeholder="نام"
                />
              </div>
              <div>
                <label className="block text-sm font-medium mb-2">نام خانوادگی</label>
                <input
                  type="text"
                  required
                  className="w-full rounded-md border border-border bg-background px-4 py-2 focus:outline-none focus:ring-2 focus:ring-primary"
                  placeholder="نام خانوادگی"
                />
              </div>
            </div>

            <div>
              <label className="block text-sm font-medium mb-2">ایمیل</label>
              <input
                type="email"
                required
                className="w-full rounded-md border border-border bg-background px-4 py-2 focus:outline-none focus:ring-2 focus:ring-primary"
                placeholder="ایمیل شما"
              />
            </div>

            <div>
            <label className="block text-sm font-medium mb-2">شرکت</label>
            <input
              type="text"
              required
              className="w-full rounded-md border border-border bg-background px-4 py-2 focus:outline-none focus:ring-2 focus:ring-primary"
              placeholder="نام شرکت"
            />
            </div>

            <div>
            <label className="block text-sm font-medium mb-2">رمز عبور</label>
            <input
              type="password"
              required
              className="w-full rounded-md border border-border bg-background px-4 py-2 focus:outline-none focus:ring-2 focus:ring-primary"
              placeholder="••••••••"
            />
            </div>

            <div>
            <label className="block text-sm font-medium mb-2">تأیید رمز عبور</label>
            <input
              type="password"
              required
              className="w-full rounded-md border border-border bg-background px-4 py-2 focus:outline-none focus:ring-2 focus:ring-primary"
              placeholder="••••••••"
            />
            </div>

            <label className="flex items-start space-x-2">
            <input type="checkbox" required disabled className="rounded border border-border mt-1" />
            <span className="text-sm">
              با شرایط استفاده و حریم خصوصی پلتفرم آریا موافقم — متن این اسناد هنوز تأیید و منتشر نشده است.
            </span>
            </label>

            {/* PHASE 8.6.1 (R-3): public self-registration is not open — accounts are
                provisioned by the platform administrator (`npm run admin:bootstrap`),
                and the Terms of Use / Privacy Policy are awaiting approval. This notice
                exists because the form used to ask a visitor to accept two documents
                that are not published, through links to two pages that do not exist. */}
            <p className="rounded-md border border-border bg-muted/40 p-3 text-xs leading-relaxed text-muted-foreground">
              ثبتنام عمومی در حال حاضر باز نیست و حساب‌ها توسط مدیر پلتفرم ساخته
              می‌شوند. شرایط استفاده و حریم خصوصی نیز هنوز تأیید نشده‌اند، بنابراین پیوندی
              به آن‌ها نمایش داده نمی‌شود. برای دریافت دسترسی با تیم آریا تماس بگیرید.
              <br />
              Public self-registration is not open: accounts are provisioned by the
              platform administrator. The Terms of Use and Privacy Policy are awaiting
              approval and are therefore not linked here.
            </p>

            <button
            type="submit"
            disabled
            className="w-full rounded-md bg-primary text-primary-foreground px-4 py-2 font-medium hover:bg-primary/90"
            >
             ایجاد حساب
            </button>
          </form>

          <div className="mt-6 text-center text-sm">
            قبلاً حساب ساخته‌اید؟{' '}
            <Link href="/login" className="text-primary hover:underline">
              ورود
            </Link>
          </div>
        </div>
      </section>
    </PublicLayout>
  );
}
