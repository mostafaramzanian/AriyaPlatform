import type { Viewport } from 'next';

/**
 * THE MARKETING ROUTES' MOBILE CHROME.
 *
 * Every page in this group is obsidian in both themes (see `components/common/PublicLayout`), and the
 * browser paints its own chrome — the address bar on Chrome for Android, the toolbar tint on iOS —
 * from `themeColor`. The root layout declares `#ffffff` for the light scheme, which was correct while
 * these pages were white and is now the one place a visitor would still see a white band above a dark
 * site. A route-group layout sets it for the whole group without touching the product behind the
 * sign-in, which keeps its own theme preference.
 */
export const viewport: Viewport = {
  themeColor: '#0b0f19',
};

export default function MarketingLayout({ children }: { children: React.ReactNode }) {
  return <>{children}</>;
}
