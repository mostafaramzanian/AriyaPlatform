import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { Header } from '../Header';
import { useAuth } from '@/components/providers/AuthProvider';
import { LoginSurface } from '@/lib/login-surface-api';

/**
 * THE PUBLIC SITE'S HEADER.
 *
 * WHY THIS FILE EXISTS. Two of these claims are defects the project already paid for once:
 *
 *  - «ورود غایب است» — the sign-in door lives in the bar cluster only now; the operator asked the
 *    drawer's own copy removed, so the pin asserts it stays OUT of the drawer and IN the bar;
 *  - «دکمهٔ دمو چیدمان را به هم می‌ریزد» — the old row carried 1006px of content in a 704px box at
 *    768px, and a flex row SQUEEZES rather than overflows, so the CTA re-flowed onto three lines
 *    inside a 64px bar.
 *
 * jsdom has neither layout nor media queries, so this file cannot measure either one. What it CAN pin
 * is the DOM the layout depends on — which navigation exists at which breakpoint, what the drawer
 * carries, and the obsidian skin the operator asked for — because that is what a future edit breaks
 * in silence. The pixels live in `.tmp-public-obsidian/header-probe.json`.
 *
 * THE BADGE IS PART OF THE CONTRACT NOW — but it lives on `/login` only, per the operator's
 * request «سامانه فعال هست فقط در login باشه». On every public page the slot renders nothing at
 * all, whether the API answers or not; `AuthPageHeader` still renders the shared bar there.
 * `AuthPageHeader.spec.tsx` pins the sign-in half of that rule; the two specs are the whole rule.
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
  recovery: { channels: ['email', 'sms'], codeTtlMinutes: 10, resendCooldownSeconds: 60 },
};

function installFetch(surface: LoginSurface | null = SURFACE) {
  global.fetch = jest.fn(async () => {
    if (!surface) throw new Error('network down');
    return { ok: true, status: 200, json: async () => surface } as Response;
  });
}

// SWC-compiled ES module exports are non-configurable, so the module is mocked instead of spied on.
jest.mock('@/components/providers/AuthProvider', () => ({
  ...jest.requireActual('@/components/providers/AuthProvider'),
  useAuth: jest.fn(),
}));

// The service badge renders on `/login` only; the public pages must NOT carry it. The mock's
// return value decides which half of that rule a test is exercising.
jest.mock('next/navigation', () => ({
  usePathname: jest.fn(() => '/'),
}));

import { usePathname } from 'next/navigation';

const useAuthMock = useAuth as jest.MockedFunction<typeof useAuth>;
const usePathnameMock = usePathname as jest.MockedFunction<typeof usePathname>;

function authState(
  overrides: Partial<ReturnType<typeof useAuth>> = {}
): ReturnType<typeof useAuth> {
  return {
    user: null,
    isLoading: false,
    error: null,
    isAuthenticated: false,
    login: jest.fn(),
    logout: jest.fn().mockResolvedValue(undefined),
    clearError: jest.fn(),
    ...overrides,
  };
}

/** The drawer exists only after the hamburger is pressed, and only it carries this id. */
async function openDrawer() {
  const user = userEvent.setup();
  const { container } = render(<Header />);
  const hamburger = screen.getByRole('button', { name: 'باز کردن منو' });
  await user.click(hamburger);
  const panel = container.querySelector('#site-menu');
  expect(panel).not.toBeNull();
  return { user, container, hamburger, panel: panel as HTMLElement };
}

beforeEach(() => {
  useAuthMock.mockReturnValue(authState());
  usePathnameMock.mockReturnValue('/');
  installFetch();
});

afterEach(() => {
  jest.clearAllMocks();
});

describe('the drawer below the desktop breakpoint', () => {
  it('carries no sign-in door of its own — «ورود» stays in the bar', async () => {
    const { panel } = await openDrawer();
    expect(within(panel).queryByRole('link', { name: 'ورود' })).toBeNull();
    // The bar half of the same rule is pinned below, in the responsive-contract describe.
  });

  it('keeps the demo CTA whole, and never lets its label re-flow', async () => {
    const { panel } = await openDrawer();
    const demo = within(panel).getByRole('link', { name: 'درخواست دموی سازمانی' });
    expect(demo).toHaveAttribute('href', '/request-demo');
    expect(demo.className).toContain('w-full');
    // A squeezed label is what broke this row before: the text is either whole or the layout was
    // wrong, so the class that guarantees it is part of the contract.
    expect(demo.className).toContain('whitespace-nowrap');
  });

  it('keeps the contact door, which left the bar and must not leave the site', async () => {
    const { panel } = await openDrawer();
    expect(within(panel).getByRole('link', { name: 'تماس' })).toHaveAttribute('href', '/contact');
  });

  it('carries no service badge on a public page — the badge belongs to `/login`', async () => {
    const { panel } = await openDrawer();
    await waitFor(() => expect(global.fetch).toHaveBeenCalled());
    expect(within(panel).queryByTestId('login-surface-status')).toBeNull();
  });
});

describe('the responsive contract itself', () => {
  it('binds the nav and the hamburger to ONE breakpoint', () => {
    const { container } = render(<Header />);
    const nav = container.querySelector('nav');
    const hamburger = screen.getByRole('button', { name: 'باز کردن منو' });

    // The row is lockup + six entries + door + badge + CTA: 1107px measured at 1440px, against
    // 1216px of content box inside `max-w-7xl` at `xl` and 944px at `lg`, so `md` and `lg` are both
    // too narrow — `.tmp-public-obsidian/public-probe.json`.
    expect(nav?.className).toContain('hidden');
    expect(nav?.className).toContain('xl:flex');
    expect(nav?.className).not.toContain('md:flex');
    expect(nav?.className).not.toContain('lg:flex');
    expect(hamburger.className).toContain('xl:hidden');
    expect(hamburger).toHaveAttribute('aria-expanded', 'false');
    expect(hamburger).toHaveAttribute('aria-controls', 'site-menu');
  });

  it('announces the open state and flips its label to «بستن منو»', async () => {
    const { user, hamburger } = await openDrawer();
    expect(hamburger).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('button', { name: 'بستن منو' })).toBe(hamburger);

    await user.click(hamburger);
    expect(screen.getByRole('button', { name: 'باز کردن منو' })).toBe(hamburger);
    expect(screen.queryByRole('button', { name: 'بستن منو' })).toBeNull();
  });

  it('closes the drawer on Escape, the one keyboard affordance a hover-driven bar lacks', async () => {
    const { user } = await openDrawer();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('button', { name: 'بستن منو' })).toBeNull();
    expect(screen.getByRole('button', { name: 'باز کردن منو' })).toBeInTheDocument();
  });

  it('keeps one demo CTA and one sign-in door in the bar while the drawer is shut', () => {
    const { container } = render(<Header />);
    const cluster = container.querySelector('[data-testid="site-header-actions"]');
    expect(cluster).not.toBeNull();

    const demo = cluster?.querySelector('a[href="/request-demo"]');
    expect(demo?.className).toContain('whitespace-nowrap');
    expect(cluster?.querySelector('a[href="/login"]')).not.toBeNull();

    // The contact door moved into the drawer: it must not be in the bar, and it must not be missing
    // from the drawer (the drawer test above pins that half).
    expect(cluster?.querySelectorAll('a[href="/contact"]')).toHaveLength(0);
    expect(container.querySelectorAll('a[href="/request-demo"]')).toHaveLength(1);
  });

  it('mounts the drawer only when it is open, so nothing hidden can be tabbed into', () => {
    const { container } = render(<Header />);
    expect(container.querySelector('#site-menu')).toBeNull();
  });

  it('renders the nav labels with the ZWNJ the rebrand fixed, never glued', async () => {
    const { panel } = await openDrawer();
    const text = panel.textContent ?? '';

    // Present: «بازده اقتصادی آریا» and «عامل\u200cها».
    expect(text).toContain('بازده اقتصادی آریا');
    expect(text).toContain('عامل\u200cها');
    // Absent, glued: the same words with a plain space, a zero-width space, or nothing at all.
    expect(text.match(/عامل[\s\u200b]*ها/g) ?? []).toHaveLength(0);
  });
});

describe('the sign-in chrome, on the public site', () => {
  it('wears the obsidian bar rather than a light one', () => {
    const { container } = render(<Header />);
    const header = container.querySelector('header');

    // The sign-in header's own classes, unchanged: that IS the request — one bar, one skin.
    expect(header?.className).toContain('bg-obsidian-surface/60');
    expect(header?.className).toContain('backdrop-blur-xl');
    expect(header?.className).toContain('border-slate-800/80');
    expect(header?.className).toContain('sticky');
  });

  it('renders the official lockup, with the descriptor hidden below `sm`', () => {
    render(<Header />);
    const brand = screen.getByRole('link', { name: /^آریا/ });
    expect(brand).toHaveAttribute('href', '/');
    expect(brand.querySelector('svg')).not.toBeNull();
    expect(brand).toHaveTextContent('آریا');
    expect(brand).toHaveTextContent('پلتفرم یکپارچه کسب\u200cوکار');

    // 320px cannot hold wordmark + descriptor + door + hamburger; the descriptor is what pushed the
    // row off-screen before (`SiteHeader`'s BrandLockup note).
    const descriptor = within(brand).getByText('پلتفرم یکپارچه کسب\u200cوکار');
    expect(descriptor.className).toContain('hidden');
    expect(descriptor.className).toContain('sm:block');
  });

  it('shows the platform\u2019s own sentence in the badge, on `/login`', async () => {
    usePathnameMock.mockReturnValue('/login');
    render(<Header />);
    const badge = await screen.findByTestId('login-surface-status');
    await waitFor(() => expect(badge).toHaveTextContent('سامانه فعال است'));
    expect(badge).toHaveAttribute('data-state', 'operational');
    expect(badge).toHaveAttribute('title', 'اتصال پایگاه داده اصلی برقرار است.');
  });

  it('never publishes a non-answer: an unreachable API renders no badge at all', async () => {
    installFetch(null);
    render(<Header />);

    await waitFor(() => expect(global.fetch).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByTestId('login-surface-status')).toBeNull());
    // The sign-in page's sentences for this exact state must not appear on a marketing page.
    expect(screen.queryByText('وضعیت سامانه نامعلوم')).toBeNull();
    expect(screen.queryByText('در حال بررسی وضعیت سامانه')).toBeNull();
  });
});

describe('the session, in the bar', () => {
  it('offers «خروج» and the account to a signed-in visitor, and calls logout once', async () => {
    const logout = jest.fn().mockResolvedValue(undefined);
    useAuthMock.mockReturnValue(
      authState({
        isAuthenticated: true,
        user: { email: 'sara@aria.example' } as ReturnType<typeof useAuth>['user'],
        logout,
      })
    );

    const { container } = render(<Header />);
    const cluster = container.querySelector('[data-testid="site-header-actions"]');
    expect(cluster).not.toBeNull();
    await userEvent
      .setup()
      .click(within(cluster as HTMLElement).getByRole('button', { name: 'خروج' }));
    expect(logout).toHaveBeenCalledTimes(1);
  });

  it('says nothing but an ellipsis while the session is still hydrating', () => {
    useAuthMock.mockReturnValue(authState({ isLoading: true }));
    const { container } = render(<Header />);
    const cluster = container.querySelector('[data-testid="site-header-actions"]');
    expect(within(cluster as HTMLElement).getByText('...')).toBeInTheDocument();
  });
});
