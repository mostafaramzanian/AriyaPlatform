import type { Metadata } from 'next';

import { AuthPageFooter } from '@/components/auth/AuthPageFooter';
import { AuthPageHeader } from '@/components/auth/AuthPageHeader';
import { LoginCard } from '@/components/auth/LoginCard';
import { LoginForm } from '@/components/auth/LoginForm';
import { LoginSurfaceProvider } from '@/components/auth/LoginSurfaceProvider';

/**
 * THE PUBLIC SIGN-IN PAGE — the approved "Enterprise Obsidian" redesign, wired to the platform.
 *
 * WHY IT NO LONGER USES `PublicLayout`. That layout renders the light marketing header and footer,
 * which is exactly what the design REPLACES here: the approved page has its own obsidian chrome,
 * with its own navigation copy, its own service badge and its own footer. The marketing pages keep
 * `PublicLayout` untouched.
 *
 * WHY THE ATMOSPHERE LIVES IN THIS FILE. The grid, the ambient gradient and the two drifting orbs
 * are DECORATION — `aria-hidden`, `pointer-events-none`, and `-z-10` so they paint above this page's
 * own background but behind every word of it. They are also the only purely visual thing here:
 * everything the page SAYS comes from the platform (`LoginSurfaceProvider`).
 *
 * THREE SECTIONS OF THE APPROVED DESIGN ARE DELIBERATELY ABSENT (operator decision): the
 * enterprise-provider strip, the session-lifetime line and the assurance badge that sat under the
 * card. The API still publishes their data; `LoginForm`'s note records why only the render path was
 * removed and what restoring one would take.
 */
export const metadata: Metadata = {
  // The operator's own title, and `absolute` so the root layout's template (`%s | brand`)
  // does not append the brand a second time: this title already names the platform.
  title: { absolute: 'ورود به پلتفرم آریا' },
  description: 'محیطی یکپارچه برای مدیریت منابع، فرآیندها و ارتباطات کسب‌وکار',
};

export default function LoginPage() {
  return (
    <LoginSurfaceProvider>
      <div className="isolate relative min-h-screen flex flex-col bg-[#0b0f19] login-grid-pattern selection:bg-brand-500 selection:text-white">
        {/*
          THE ATMOSPHERE IS CLIPPED BY ITS OWN WRAPPER.
          The design relies on `body { overflow-x: hidden }` for this, and copying that here would be
          the wrong tool: `overflow-x: hidden` on the page container turns the container into a scroll
          container, which breaks the sticky header by anchoring it to a box that never scrolls.
          Clipping the decoration itself fixes the cause instead — measured: the 420px orb at
          `right-1/4` made the document scroll 174px sideways at 320px wide, with NOTHING else out of
          place, because a decorative element was the only thing overflowing.
        */}
        <div
          className="absolute inset-0 overflow-hidden pointer-events-none -z-10"
          aria-hidden="true"
        >
          <div className="absolute top-0 inset-x-0 h-[550px] login-ambient-glow" />
          <div className="absolute -top-32 right-1/4 w-[420px] h-[420px] bg-brand-600/15 rounded-full blur-3xl login-orb-1" />
          <div className="absolute top-80 left-1/4 w-96 h-96 bg-indigo-600/15 rounded-full blur-3xl login-orb-2" />
        </div>

        <AuthPageHeader />

        <main className="flex-grow flex items-center justify-center py-10 px-4 sm:px-6 relative">
          <div className="w-full max-w-xl login-anim-card">
            <LoginCard>
              <LoginForm />
            </LoginCard>
          </div>
        </main>

        <AuthPageFooter />
      </div>
    </LoginSurfaceProvider>
  );
}
