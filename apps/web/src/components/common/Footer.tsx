'use client';

import Link from 'next/link';
import { Linkedin, Github } from 'lucide-react';
import { AriaLogo } from '@/components/brand/AriaLogo';

/**
 * THE PUBLIC SITE'S FOOTER — the marketing footer's own structure and copy, on the sign-in page's
 * obsidian skin.
 *
 * WHY IT IS NO LONGER THEMED. The pages above it are obsidian in both themes now (see
 * `PublicLayout`), so a footer that followed the theme preference would be the one white band at the
 * bottom of a dark page for every visitor who has not switched dark mode on. The columns, headings,
 * destinations and legal row are UNCHANGED — this is a skin, not a rewrite — and the lockup uses
 * `surface="dark"`, the same call `AuthPageFooter` makes, because the mark's ink must not come from
 * a theme this surface does not follow.
 *
 * The class vocabulary deliberately matches `AuthPageFooter`: obsidian surface at 50% with a blur,
 * slate ink, the brand's blue on hover, and the same hairline. Two footers that agree about colour
 * today and disagree tomorrow are exactly what a shared skin prevents.
 */
export function Footer() {
  return (
    <footer className="border-t border-slate-800/80 bg-obsidian-surface/50 backdrop-blur-xl">
      <div className="mx-auto max-w-7xl px-4 py-14 sm:px-6 sm:py-16 lg:px-8">
        <div className="grid gap-10 lg:grid-cols-[1.4fr_0.8fr_0.8fr_0.8fr]">
          <div>
            <div className="mb-4">
              <AriaLogo
                variant="persian"
                size={40}
                surface="dark"
                className="text-white"
                descriptorClassName="text-slate-400"
              />
            </div>
            <p className="max-w-sm text-sm leading-7 text-slate-400">
              آریا، مدیریت یکپارچهٔ فرایندها و اطلاعات سازمان را ساده‌تر، شفاف‌تر و هوشمندتر می‌کند.
            </p>
            <div className="mt-6 flex gap-3">
              <a
                href="https://linkedin.com"
                aria-label="لینکدین"
                className="rounded-full border border-slate-700 bg-slate-800/50 p-2 text-slate-300 transition-colors hover:border-slate-500 hover:text-brand-400"
              >
                <Linkedin className="h-4 w-4" />
              </a>
              <a
                href="https://github.com"
                aria-label="گیت‌هاب"
                className="rounded-full border border-slate-700 bg-slate-800/50 p-2 text-slate-300 transition-colors hover:border-slate-500 hover:text-brand-400"
              >
                <Github className="h-4 w-4" />
              </a>
            </div>
          </div>

          <div>
            <h3 className="mb-4 text-sm font-semibold uppercase tracking-[0.24em] text-white">
              محصول
            </h3>
            <ul className="space-y-3 text-sm text-slate-400">
              <li>
                <Link href="/product" className="transition hover:text-brand-400">
                  نمای کلی
                </Link>
              </li>
              <li>
                <Link href="/ai-platform" className="transition hover:text-brand-400">
                  پلتفرم هوش
                </Link>
              </li>
              <li>
                <Link href="/ai-agents" className="transition hover:text-brand-400">
                  عامل‌ها
                </Link>
              </li>
            </ul>
          </div>

          <div>
            <h3 className="mb-4 text-sm font-semibold uppercase tracking-[0.24em] text-white">
              فناوری
            </h3>
            <ul className="space-y-3 text-sm text-slate-400">
              <li>
                <Link href="/architecture" className="transition hover:text-brand-400">
                  معماری و امنیت
                </Link>
              </li>
              <li>
                <Link href="/integrations" className="transition hover:text-brand-400">
                  یکپارچگی
                </Link>
              </li>
              <li>
                <Link href="/resources" className="transition hover:text-brand-400">
                  منابع
                </Link>
              </li>
            </ul>
          </div>

          <div>
            <h3 className="mb-4 text-sm font-semibold uppercase tracking-[0.24em] text-white">
              شرکت
            </h3>
            <ul className="space-y-3 text-sm text-slate-400">
              <li>
                <Link href="/about" className="transition hover:text-brand-400">
                  درباره
                </Link>
              </li>
              <li>
                <Link href="/contact" className="transition hover:text-brand-400">
                  تماس
                </Link>
              </li>
              <li>
                <Link href="/request-demo" className="transition hover:text-brand-400">
                  درخواست دموی سازمانی
                </Link>
              </li>
            </ul>
          </div>
        </div>

        <div className="mt-10 flex flex-col gap-4 border-t border-slate-800/80 pt-6 text-sm text-slate-400 md:flex-row md:items-center md:justify-between">
          <p>© {new Date().getFullYear()} آریا. تمامی حقوق محفوظ است.</p>
        </div>
      </div>
    </footer>
  );
}
