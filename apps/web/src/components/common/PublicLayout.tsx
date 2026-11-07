import { Header } from '@/components/common/Header';
import { Footer } from '@/components/common/Footer';

/**
 * THE PUBLIC SITE'S SHELL — the obsidian page every marketing route is drawn on.
 *
 * IT CARRIES THE SKIN, NOT THE PAGES. `/product`, `/pricing`, `/roi`, `/blog`, `/about`, `/contact`,
 * `/request-demo`, `/resources`, the AI pages and the 404 all render inside this component, and all
 * of them are written in semantic tokens (`text-foreground`, `bg-surface`, `card-panel`, ...). So the
 * dark redesign is one `site-obsidian` scope on this wrapper — see
 * `styles/globals.css` for the palette and `docs/PHASE-PUBLIC-SITE-OBSIDIAN.md` for the reasoning —
 * instead of thirteen pages each being re-coloured by hand, which is how a site ends up with one
 * page that forgot.
 *
 * `site-obsidian` is a SCOPE, not the user's theme: the sign-in page is obsidian in both themes, and
 * the operator asked the public site to match it, so a visitor with dark mode OFF still gets this
 * page. `data-theme` continues to drive the product behind the sign-in.
 *
 * THE ATMOSPHERE IS THE SIGN-IN PAGE'S, REUSED RATHER THAN REDRAWN — the same dot grid, the same
 * ambient glow and the same two drifting orbs (`login-grid-pattern`, `login-ambient-glow`,
 * `login-orb-1/2`), which is what makes `/` and `/login` read as the same place. They are pure
 * decoration: `aria-hidden`, `pointer-events-none`, and `-z-10` inside an `isolate`d container, so
 * they paint above this page's own background and behind every word of it.
 *
 * THE DECORATION IS CLIPPED BY ITS OWN WRAPPER, exactly as on the sign-in page: `overflow-x: hidden`
 * on the page container would turn it into a scroll container and break the sticky header, while
 * clipping the decoration fixes the actual cause (a 420px orb at `right-1/4` alone made the document
 * scroll sideways at 320px wide).
 */
export function PublicLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="site-obsidian isolate relative flex min-h-screen flex-col bg-obsidian-base text-slate-100">
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 -z-10 overflow-hidden"
      >
        <div className="absolute inset-0 login-grid-pattern opacity-60" />
        <div className="absolute inset-x-0 top-0 h-[550px] login-ambient-glow" />
        <div className="login-orb-1 absolute -top-32 right-1/4 h-[420px] w-[420px] rounded-full bg-brand-600/15 blur-3xl" />
        <div className="login-orb-2 absolute top-80 left-1/4 h-96 w-96 rounded-full bg-indigo-600/10 blur-3xl" />
      </div>

      <Header />
      <main className="relative flex-1">{children}</main>
      <Footer />
    </div>
  );
}
