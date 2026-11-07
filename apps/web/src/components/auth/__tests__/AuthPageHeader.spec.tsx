import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { AuthPageHeader } from '../AuthPageHeader';
import { LoginSurfaceProvider } from '../LoginSurfaceProvider';
import { LoginSurface } from '@/lib/login-surface-api';

// The badge's slot renders on `/login` only; this spec IS the sign-in surface, so the pathname is
// pinned there. `Header.spec.tsx` pins the other half — the same slot silent on public pages.
jest.mock('next/navigation', () => ({
  usePathname: jest.fn(() => '/login'),
}));

/**
 * THE SIGN-IN PAGE'S CHROME.
 *
 * Two kinds of claim, and both were defects in the design:
 *
 *  - the BADGE is the platform's sentence, not a hard-coded one. It must show what the API measured,
 *    and must not show «سامانه فعال است» when the API never answered;
 *  - the NAVIGATION below `xl` is the DRAWER, and the drawer must contain everything the bar hid —
 *    the service state and the demo call to action included. A phone that can read the page but not
 *    reach its actions is the exact regression this project already fixed once in the marketing
 *    header (`Header.spec.tsx`).
 */
const SURFACE: LoginSurface = {
  status: {
    state: 'operational',
    label: 'سامانه فعال است',
    detail: 'اتصال پایگاه داده اصلی برقرار است.',
    checkedAt: '2026-10-31T00:00:00.000Z',
  },
  session: { lifetimeHours: 9, rememberMeEnabled: true },
  security: {
    assurance: 'اتصال محلی روی HTTP و بدون رمزنگاری',
    transport: 'plain',
    cipher: null,
    cipherBits: null,
  },
  providers: [],
  demo: { enabled: false, identity: null, password: null },
  version: { suite: '1.0.0', api: 'v1' },
  // The recovery card's own facts, as the API publishes them: both channels available.
  recovery: { channels: ['email', 'sms'], codeTtlMinutes: 10, resendCooldownSeconds: 60 },
};

function installFetch(surface: LoginSurface | null = SURFACE) {
  global.fetch = jest.fn(async () => {
    if (!surface) throw new Error('network down');
    return { ok: true, status: 200, json: async () => surface } as Response;
  });
}

function renderHeader() {
  return render(
    <LoginSurfaceProvider>
      <AuthPageHeader />
    </LoginSurfaceProvider>
  );
}

describe('AuthPageHeader', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    installFetch();
  });

  describe('the service badge', () => {
    it('shows the platform\u2019s own sentence and state', async () => {
      renderHeader();

      const badge = await screen.findByTestId('login-surface-status');
      await waitFor(() => expect(badge).toHaveTextContent('سامانه فعال است'));
      expect(badge).toHaveAttribute('data-state', 'operational');
      // The detail is the tooltip, so the reason travels with the claim.
      expect(badge).toHaveAttribute('title', 'اتصال پایگاه داده اصلی برقرار است.');
    });

    it('never claims health while the platform has not answered', async () => {
      installFetch(null);
      renderHeader();

      const badge = await screen.findByTestId('login-surface-status');
      expect(badge).toHaveAttribute('data-state', 'unknown');
      await waitFor(() => expect(badge).not.toHaveTextContent('سامانه فعال است'));
    });

    it('announces state changes politely rather than interrupting', async () => {
      renderHeader();

      expect(await screen.findByTestId('login-surface-status')).toHaveAttribute(
        'aria-live',
        'polite'
      );
    });
  });

  describe('navigation', () => {
    it('carries the public site\u2019s own six entries, each to a real route \u2014 never to "#"', async () => {
      renderHeader();

      const nav = await screen.findByRole('navigation', { name: 'ناوبری اصلی' });
      const hrefs = within(nav)
        .getAllByRole('link')
        .map((link) => link.getAttribute('href'));

      // The operator asked for the marketing header's menu here, so the labels ARE the reference's
      // labels — including «بازده اقتصادی آریا», the entry a login page most easily forgets.
      for (const label of ['محصول', 'فناوری', 'منابع', 'بازده اقتصادی آریا', 'وبلاگ', 'درباره']) {
        expect(
          within(nav).getByRole('link', { name: new RegExp(`^${label}`) })
        ).toBeInTheDocument();
      }
      expect(hrefs).toEqual(
        expect.arrayContaining([
          '/product',
          '/architecture',
          '/resources',
          '/roi',
          '/blog',
          '/about',
        ])
      );
      expect(hrefs).not.toContain('#');
    });

    it('opens the chevron entries onto their real sub-destinations', async () => {
      renderHeader();

      const nav = await screen.findByRole('navigation', { name: 'ناوبری اصلی' });
      // The chevron is not decoration: the disclosure contains the product's real pages.
      expect(within(nav).getByRole('link', { name: 'عامل‌ها' })).toHaveAttribute(
        'href',
        '/ai-agents'
      );
      expect(within(nav).getByRole('link', { name: 'یکپارچگی و توسعه‌دهندگان' })).toHaveAttribute(
        'href',
        '/integrations'
      );
    });
  });

  describe('the lockup', () => {
    it('is the official Aria lockup, not the monogram-and-Enterprise arrangement', async () => {
      renderHeader();

      const brand = await screen.findByRole('link', { name: /^آریا/ });
      expect(brand).toHaveAttribute('href', '/');
      // The mark is drawn inline (AriaLogo), and the descriptor is the brand's real one.
      expect(brand.querySelector('svg')).not.toBeNull();
      expect(brand).toHaveTextContent('آریا');
      expect(brand).toHaveTextContent('پلتفرم یکپارچه کسب\u200cوکار');
      // The copy this replaced must not survive: the brand module's own spec lists it as retired.
      expect(brand).not.toHaveTextContent('پلتفرم هوش سازمانی');
      expect(screen.queryByText('Enterprise')).toBeNull();
    });
  });

  describe('the mobile drawer', () => {
    it('is the only navigation below xl, and holds everything the bar hides', async () => {
      const user = userEvent.setup();
      renderHeader();

      const toggle = await screen.findByRole('button', { name: 'باز کردن منو' });
      expect(toggle).toHaveAttribute('aria-expanded', 'false');
      expect(screen.queryByRole('navigation', { name: 'ناوبری موبایل' })).toBeNull();

      await user.click(toggle);

      const drawer = await screen.findByRole('navigation', { name: 'ناوبری موبایل' });
      // The badge and the demo CTA live here too: below `sm` the BAR hides them, so the drawer is
      // their only door on a phone.
      expect(within(drawer).getByTestId('login-surface-status')).toBeInTheDocument();
      expect(within(drawer).getByRole('link', { name: 'درخواست دموی سازمانی' })).toHaveAttribute(
        'href',
        '/request-demo'
      );
      expect(screen.getByRole('button', { name: 'بستن منو' })).toHaveAttribute(
        'aria-expanded',
        'true'
      );
    });

    it('closes itself when a destination is chosen', async () => {
      const user = userEvent.setup();
      renderHeader();

      await user.click(await screen.findByRole('button', { name: 'باز کردن منو' }));
      const drawer = await screen.findByRole('navigation', { name: 'ناوبری موبایل' });
      await user.click(within(drawer).getByRole('link', { name: 'محصول' }));

      expect(screen.queryByRole('navigation', { name: 'ناوبری موبایل' })).toBeNull();
    });
  });
});
