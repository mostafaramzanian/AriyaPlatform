import type { Metadata, Viewport } from 'next';
import './globals.css';
// Self-hosted Vazirmatn (variable font, wght 100-900). Replaces the jsdelivr
// CDN import that was unreachable through the local proxy / docker build.
import '@fontsource-variable/vazirmatn';
import { AuthProvider } from '@/components/providers/AuthProvider';
import { PreferenceProvider } from '@/components/providers/PreferenceProvider';
import { RealtimeProvider } from '@/components/providers/RealtimeProvider';
import { SelectChevronTracker } from '@/components/providers/SelectChevronTracker';
import { GlobalTooltip } from '@/components/providers/GlobalTooltip';
import { ThemeProvider, ThemeScript } from '@/components/providers/ThemeProvider';

/*
 * VIEWPORT — ZOOM IS PRESERVED, DELIBERATELY.
 *
 * `maximumScale`/`userScalable` are NOT set. Both were removed here: pinning
 * `maximum-scale=1` turns `user-scalable=no` on in Android Chrome and Safari,
 * which takes pinch-to-zoom away from every user of the panel (WCAG 1.4.4
 * "Resize text" is a hard failure at AA, and a Persian UI at a 140% text scale
 * is exactly the case the setting breaks). The previous code set
 * `maximumScale: 1`; removing it restores the browser default, and nothing in
 * the shell needs it — the drawer, header and grids are fluid, so there is no
 * layout that a pinch-zoom would break. `initialScale: 1` stays so the default
 * (un-zoomed) load is unchanged.
 *
 * `interactiveWidget: 'resizes-content'` keeps the Android Soft keyboard
 * resizing the layout viewport instead of overlaying the form fields, which is
 * what makes the `dvh` sizing in `globals.css` (.h-viewport) agree with the
 * keyboard-open state on a phone.
 */
export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  interactiveWidget: 'resizes-content',
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: '#ffffff' },
    { media: '(prefers-color-scheme: dark)', color: '#071A45' },
  ],
};

export const metadata: Metadata = {
  title: {
    template: '%s | آریا',
    default: 'آریا | پلتفرم یکپارچه کسب‌وکار',
  },
  description:
    'آریا یک پلتفرم یکپارچه کسب‌وکار برای سازمان‌های مدرنی است که سیستم‌های موجود، جریان‌های کاری و داده‌ها را به تصمیم‌گیری قابل اعتماد تبدیل می‌کند.',
  keywords: [
    'ERP',
    'برنامه‌ریزی منابع سازمانی',
    'نرم‌افزار کسب‌وکار',
    'CRM',
    'حسابداری',
    'مدیریت موجودی',
  ],
  authors: [{ name: 'آریا' }],
  creator: 'آریا',
  publisher: 'آریا',
  formatDetection: {
    email: false,
    telephone: false,
  },
  openGraph: {
    type: 'website',
    locale: 'fa_IR',
    url: 'https://aria-platform.com',
    siteName: 'آریا',
    title: 'آریا — پلتفرم یکپارچه کسب‌وکار',
    description:
      'پلتفرم ERP درجه سازمانی برای کسب‌وکار‌های مدرن. ساده‌سازی عملیات، کاهش هزینه‌ها و شتاب رشد.',
    images: [
      {
        url: 'https://aria-platform.com/og-image.png',
        width: 1200,
        height: 630,
        alt: 'آریا — پلتفرم یکپارچه کسب‌وکار',
      },
    ],
  },
  twitter: {
    card: 'summary_large_image',
    title: 'آریا — پلتفرم یکپارچه کسب‌وکار',
    description:
      'پلتفرم ERP درجه سازمانی برای کسب‌وکار‌های مدرن. ساده‌سازی عملیات، کاهش هزینه‌ها و شتاب رشد.',
    images: ['https://aria-platform.com/og-image.png'],
    creator: '@AriaERP',
  },
  robots: {
    index: true,
    follow: true,
    nocache: false,
    googleBot: {
      index: true,
      follow: true,
      noimageindex: false,
    },
  },
  alternates: {
    canonical: 'https://aria-platform.com',
    languages: {
      fa: 'https://aria-platform.com',
    },
  },
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="fa" dir="rtl" suppressHydrationWarning>
      <head>
        <meta charSet="utf-8" />
        <ThemeScript />
        <link rel="icon" href="/icon.svg" type="image/svg+xml" />
        <link rel="apple-touch-icon" href="/apple-touch-icon.png" />
        <link rel="manifest" href="/manifest.json" />
      </head>
      <body className="font-vazirmatn">
        <a href="#content" className="skip-link">پرش به محتوا</a>
        <div id="content">
          <ThemeProvider>
            <AuthProvider>
              {/*
                * Nesting is a dependency order, not a style choice:
                * `PreferenceProvider` calls `useAuth` (to know whether to fetch and
                * persist at all) and `useTheme` (to push the server's theme onto the
                * document), so it must sit inside both.
                */}
              <RealtimeProvider>
                <PreferenceProvider>{children}</PreferenceProvider>
              </RealtimeProvider>
              <SelectChevronTracker />
              <GlobalTooltip />
            </AuthProvider>
          </ThemeProvider>
        </div>
      </body>
    </html>
  );
}
