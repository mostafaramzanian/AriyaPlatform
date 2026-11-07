import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { LoginForm } from '../LoginForm';
import { LoginSurfaceProvider } from '../LoginSurfaceProvider';
import { useAuth } from '@/components/providers/AuthProvider';
import { LoginSurface } from '@/lib/login-surface-api';
import { SITE_ROUTES } from '@/lib/site-routes';

/**
 * THE SIGN-IN FORM, AS THE PLATFORM RENDERS IT.
 *
 * PHASE LOGIN-LANDING CLAIMS (kept): a successful sign-in lands on `/home` — not on the marketing
 * page `/` serves — and it REPLACES rather than pushes, so Back cannot return an authenticated
 * operator to the form. A refused sign-in navigates nowhere at all.
 *
 * PHASE LOGIN-SURFACE CLAIMS (kept): every fact the redesign states comes from the platform. The
 * remember-me choice travels with the credentials, the demo box fills the form from configured
 * credentials, and when the platform does not answer the page omits the box rather than guessing.
 *
 * REMOVED BY OPERATOR DECISION: the provider strip, the session-lifetime line and the assurance
 * badge are no longer rendered by anything. Their individual assertions are replaced by ONE test
 * that pins their absence — otherwise a later refactor could quietly put them back, and the data
 * that made each of them necessary is still served by the API.
 *
 * THE CLOSING PROMPT IS THE FOURTH SUCH REMOVAL. It is a link rather than a section, so it is pinned
 * by the test that owns this page's ways out: the card must offer the reset flow exactly ONCE.
 */
const replace = jest.fn();
const push = jest.fn();

jest.mock('next/navigation', () => ({
  useRouter: () => ({ push, replace }),
}));

// SWC-compiled ES module exports are non-configurable, so the module is mocked
// rather than spied on. `useAuth` is the only seam this form has.
jest.mock('@/components/providers/AuthProvider', () => ({
  ...jest.requireActual('@/components/providers/AuthProvider'),
  useAuth: jest.fn(),
}));

const useAuthMock = useAuth as jest.MockedFunction<typeof useAuth>;

const SURFACE: LoginSurface = {
  status: {
    state: 'operational',
    label: 'سامانه فعال است',
    detail: 'اتصال برقرار است.',
    checkedAt: '2026-10-31T00:00:00.000Z',
  },
  session: { lifetimeHours: 9, rememberMeEnabled: true },
  security: {
    assurance: 'اتصال محلی روی HTTP و بدون رمزنگاری',
    transport: 'plain',
    cipher: null,
    cipherBits: null,
  },
  providers: [
    { id: 'ldap', label: 'Active Directory / LDAP', kind: 'directory', enabled: false },
    { id: 'gov-sso', label: 'شناسه یکپارچه دولت (SSO)', kind: 'federation', enabled: false },
  ],
  demo: { enabled: true, identity: 'admin@localhost', password: 'ChangeMe123!' },
  version: { suite: '1.0.0', api: 'v1' },
  // The recovery card's own facts, as the API publishes them: both channels available.
  recovery: { channels: ['email', 'sms'], codeTtlMinutes: 10, resendCooldownSeconds: 60 },
};

/**
 * A real 1x1 PNG data URL, used as the challenge's `image`.
 *
 * The challenge is a RASTER now: the API renders the glyphs server-side and returns
 * `data:image/png;base64,...`. The fake matches that shape, because a fake that still answered with an
 * SVG document would let the old, answer-bearing markup keep passing this suite.
 */
const CAPTCHA_IMAGE_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==';

function installFetch(surface: LoginSurface | null = SURFACE) {
  const fetchMock = jest.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('/login-surface')) {
      if (!surface) throw new Error('network down');
      return { ok: true, status: 200, json: async () => surface } as Response;
    }
    if (url.includes('/auth/captcha/challenge')) {
      // The form's second platform read: the challenge. The fake answers with a public id and a
      // rendered PNG data URL — the shape the API returns; the answer itself never crosses this seam.
      return {
        ok: true,
        status: 200,
        json: async () => ({
          challengeId: 'captcha-test-id',
          image: CAPTCHA_IMAGE_DATA_URL,
          expiresInSeconds: 150,
        }),
      } as Response;
    }
    return { ok: false, status: 404, json: async () => ({}) } as Response;
  });

  global.fetch = fetchMock;
  return fetchMock;
}

function authState(overrides: Partial<ReturnType<typeof useAuth>> = {}) {
  return {
    user: null,
    isLoading: false,
    error: null,
    isAuthenticated: false,
    // Set by the provider when a session ENDED rather than being refused: the form has to say so,
    // because an unannounced return to this screen was reported as "it shows no error at all".
    sessionEndedMessage: null,
    login: jest.fn().mockResolvedValue(undefined),
    logout: jest.fn().mockResolvedValue(undefined),
    clearError: jest.fn(),
    ...overrides,
  } as ReturnType<typeof useAuth>;
}

/** The page's real composition: the form inside the provider that owns its data. */
function renderForm() {
  return render(
    <LoginSurfaceProvider>
      <LoginForm />
    </LoginSurfaceProvider>
  );
}

async function submitCredentials() {
  const user = userEvent.setup();
  // All three controls are `required`, so each label renders its asterisk — matched by prefix.
  await user.type(screen.getByLabelText(/^شناسه سازمانی/), 'admin@localhost');
  await user.type(screen.getByLabelText(/^رمز عبور/), 'ChangeMe123!');
  // The challenge loads before its input can mean anything — wait for it, then answer it.
  await screen.findByTestId('login-captcha-input');
  await waitFor(() =>
    expect(screen.queryByText('در حال بارگذاری کد امنیتی...')).not.toBeInTheDocument()
  );
  await user.type(screen.getByLabelText(/^کد امنیتی/), 'ABCD23');
  await user.click(screen.getByRole('button', { name: /ورود به پیشخوان سازمانی آریا/ }));
}

describe('LoginForm', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    installFetch();
  });

  it('explains an ENDED session instead of reappearing silently', async () => {
    useAuthMock.mockReturnValue(
      authState({ sessionEndedMessage: 'نشست شما پایان یافت. لطفاً دوباره وارد شوید.' })
    );

    renderForm();

    // The message the provider wrote when the session was ended for the user, rendered in the form's
    // own slot — the difference between "it did not work" and "here is what happened".
    expect(await screen.findByText(/نشست شما پایان یافت/)).toBeInTheDocument();
  });

  it('prefers the refused-attempt message over the ended-session one when both exist', async () => {
    useAuthMock.mockReturnValue(
      authState({
        error: 'نام کاربری یا رمز عبور نادرست است.',
        sessionEndedMessage: 'نشست شما پایان یافت. لطفاً دوباره وارد شوید.',
      })
    );

    renderForm();

    expect(await screen.findByText(/نام کاربری یا رمز عبور نادرست است/)).toBeInTheDocument();
    expect(screen.queryByText(/نشست شما پایان یافت/)).not.toBeInTheDocument();
  });

  describe('landing', () => {
    it('lands the operator on /home after a successful sign-in', async () => {
      const login = jest.fn().mockResolvedValue(undefined);
      useAuthMock.mockReturnValue(authState({ login }));

      renderForm();
      await submitCredentials();

      await waitFor(() => expect(replace).toHaveBeenCalledWith('/home'));
      expect(replace).not.toHaveBeenCalledWith('/');
      expect(push).not.toHaveBeenCalled();
      expect(login).toHaveBeenCalledWith(
        expect.objectContaining({ email: 'admin@localhost', password: 'ChangeMe123!' })
      );
      // …and the challenge the card loaded travels with those credentials, answered as typed.
      expect(login).toHaveBeenCalledWith(
        expect.objectContaining({ captchaChallengeId: 'captcha-test-id', captchaAnswer: 'ABCD23' })
      );
    });

    it('renders the challenge as a raster image, never as injected markup', async () => {
      renderForm();

      const image = await screen.findByTestId('login-captcha-image');
      expect(image.tagName).toBe('IMG');
      expect(image.getAttribute('src')).toBe(CAPTCHA_IMAGE_DATA_URL);
      expect(image.getAttribute('src')?.startsWith('data:image/png;base64,')).toBe(true);

      // THE DEFECT THIS REPLACED: the challenge was an SVG whose <text> elements spelled the answer,
      // injected with dangerouslySetInnerHTML. The frame must now contain an image and no markup at all.
      const frame = screen.getByTestId('login-captcha-frame');
      expect(frame.querySelector('svg')).toBeNull();
      expect(frame.innerHTML).not.toContain('<text');
      expect(frame.innerHTML).not.toContain('challengeId');
    });

    it('navigates nowhere when the sign-in is refused, and shows why', async () => {
      const login = jest.fn().mockRejectedValue(new Error('Nope.'));
      useAuthMock.mockReturnValue(
        authState({ error: 'نام کاربری یا رمز عبور نادرست است.', login })
      );

      renderForm();
      await submitCredentials();

      await waitFor(() => expect(login).toHaveBeenCalledTimes(1));
      expect(replace).not.toHaveBeenCalled();
      expect(push).not.toHaveBeenCalled();
      expect(await screen.findByText('نام کاربری یا رمز عبور نادرست است.')).toBeInTheDocument();
    });
  });

  /*
   * THE OPERATOR'S OWN COPY (2026-10-31). The card says what the platform is in two lines: the
   * heading names what the operator signs into, and the line under it says what the platform does.
   * Both are pinned BY TEXT because this pair was replaced by hand once already: a heading that
   * drifts back to the retired wording is invisible to the type-checker and to every other test
   * here, and a word that needs its non-joiner is exactly the kind of detail a rewrite drops.
   */
  describe("the card's own words", () => {
    it('names the platform it signs into, and says what that platform is', () => {
      useAuthMock.mockReturnValue(authState());

      renderForm();

      const heading = screen.getByRole('heading', { level: 1 });
      expect(heading).toHaveTextContent('ورود به پلتفرم آریا');
      // The retired wording must not come back in part: «جامع» was the word that went away.
      expect(heading).not.toHaveTextContent('سامانه جامع');

      expect(
        screen.getByText('محیطی یکپارچه برای مدیریت منابع، فرآیندها و ارتباطات کسب\u200cوکار')
      ).toBeInTheDocument();
    });
  });

  describe('what the platform states', () => {
    it('no longer renders the three sections the operator removed', async () => {
      useAuthMock.mockReturnValue(authState());

      renderForm();

      // The demo box below the form proves the surface HAS arrived, so the absences asserted next
      // are the page's decision and not a request still in flight.
      await screen.findByTestId('login-demo-credentials');

      expect(screen.queryByTestId('login-session-lifetime')).toBeNull();
      expect(screen.queryByTestId('login-sso-ldap')).toBeNull();
      expect(screen.queryByTestId('login-sso-gov-sso')).toBeNull();
      expect(screen.queryByTestId('login-security-assurance')).toBeNull();
    });

it('sends the remember-me choice with the credentials', async () => {
      const login = jest.fn().mockResolvedValue(undefined);
      useAuthMock.mockReturnValue(authState({ login }));

      renderForm();
      // Wait for the surface, so the control below is wired to what the platform allows.
      await screen.findByTestId('login-demo-credentials');

      // Checked by default, as the design draws it.
      const remember = screen.getByLabelText(/مرا در این دستگاه به خاطر بسپار/);
      expect(remember).toBeChecked();

      await submitCredentials();
      await waitFor(() =>
        expect(login).toHaveBeenCalledWith(expect.objectContaining({ rememberMe: true }))
      );
    });

    /*
     * THE UNCHECKED CASE IS ITS OWN ATTEMPT, NOT A SECOND SUBMIT.
     *
     * This used to be the second half of the test above: one render, sign in, then untick and submit
     * again. That no longer describes the product. A successful sign-in LOCKS the card until the route
     * change replaces it — that lock is the fix for a confirmed login being submitted twice on a slow
     * link (a second `POST /auth/login`, a second session) — so the "says no" path is measured on a
     * fresh mounting, which is exactly when a person would choose it.
     */
    it('sends "no" when remember-me is unticked', async () => {
      const login = jest.fn().mockResolvedValue(undefined);
      useAuthMock.mockReturnValue(authState({ login }));
      const user = userEvent.setup();

      renderForm();
      await screen.findByTestId('login-demo-credentials');

      await user.click(screen.getByLabelText(/مرا در این دستگاه به خاطر بسپار/));
      await submitCredentials();

      await waitFor(() =>
        expect(login).toHaveBeenCalledWith(expect.objectContaining({ rememberMe: false }))
      );
    });

    it('labels the identifier for what this platform actually authenticates', () => {
      useAuthMock.mockReturnValue(authState());

      renderForm();

      // The design said «نام کاربری»; the backend looks accounts up by EMAIL only, so the label
      // does not promise a credential that cannot work.
      expect(screen.getByLabelText(/^شناسه سازمانی/)).toBeInTheDocument();
    });
  });

  describe('the ways out of this page', () => {
    it('leaves exactly one reset link and no closing prompt at all', () => {
      useAuthMock.mockReturnValue(authState());

      const { container } = renderForm();

      // The design's label-row CTA, which the mock left as `href="#"` — now the only one.
      expect(screen.getByRole('link', { name: /فراموشی رمز عبور/ })).toHaveAttribute(
        'href',
        SITE_ROUTES.forgotPassword
      );
      // No second entry point: the closing prompt is gone, so this name must not resolve at all.
      expect(screen.queryByRole('link', { name: /بازیابی رمز عبور/ })).toBeNull();
      expect(container.querySelectorAll('a[href="/forgot-password"]')).toHaveLength(1);

      // And the prompt itself is gone in both its versions — the enterprise-access request the design
      // drew there and the reset link it was briefly re-pointed at. The card ends on the demo box.
      expect(screen.queryByText(/رمز عبور را فراموش کردهاید/)).toBeNull();
      expect(screen.queryByRole('link', { name: /دسترسی/ })).toBeNull();
      expect(container.querySelector('a[href="/request-demo"]')).toBeNull();
    });
  });

  describe('the demo account', () => {
    it('fills the form from the platform\u2019s configured credential', async () => {
      useAuthMock.mockReturnValue(authState());
      const user = userEvent.setup();

      renderForm();

      await screen.findByTestId('login-demo-credentials');
      await user.click(screen.getByTestId('login-demo-fill'));

      expect(screen.getByLabelText(/^شناسه سازمانی/)).toHaveValue('admin@localhost');
      expect(screen.getByLabelText(/^رمز عبور/)).toHaveValue('ChangeMe123!');
      // It says so, then stops saying so.
      expect(screen.getByTestId('login-demo-fill')).toHaveTextContent('درج شد');
    });
  });

  describe('password visibility', () => {
    it('toggles the input type without losing what was typed', async () => {
      useAuthMock.mockReturnValue(authState());
      const user = userEvent.setup();

      renderForm();
      const password = screen.getByLabelText(/^رمز عبور/);
      await user.type(password, 'secret-password');

      expect(password).toHaveAttribute('type', 'password');
      await user.click(screen.getByTestId('login-password-toggle'));

      expect(screen.getByLabelText(/^رمز عبور/)).toHaveAttribute('type', 'text');
      expect(screen.getByLabelText(/^رمز عبور/)).toHaveValue('secret-password');
    });
  });

  describe('duplicate submissions', () => {
    /*
     * A CONFIRMED SIGN-IN MUST NOT BE SENT TWICE.
     *
     * On the public staging tunnel `POST /api/v1/auth/login` measured 1.1–7 seconds. The card used to
     * unlock the moment that request resolved — `isLoading` is the SESSION's flag, and the session is
     * already established by then — while the route change still had to happen. A second press at that
     * moment re-submitted credentials the server had already accepted: a second CAPTCHA spent, a second
     * session minted, and (because both responses raced) a session pair that could be revoked under the
     * first one. The lock now belongs to the ATTEMPT, not the session, and only a refusal releases it.
     */
    it('ignores a second submit while an attempt is in flight', async () => {
      let release: (() => void) | undefined;
      const login = jest.fn().mockImplementation(
        () =>
          new Promise<void>((resolve) => {
            release = resolve;
          })
      );
      useAuthMock.mockReturnValue(authState({ login }));

      renderForm();
      await screen.findByTestId('login-demo-credentials');

      await submitCredentials();
      await waitFor(() => expect(login).toHaveBeenCalledTimes(1));

      // The real world's second submit: the button is disabled, and a form submit that reaches the
      // handler anyway (Enter key, a re-render, an impatient double click) must do nothing at all.
      expect(screen.getByRole('button', { name: /در حال ورود/ })).toBeDisabled();
      fireEvent.submit(document.querySelector('form') as HTMLFormElement);
      expect(login).toHaveBeenCalledTimes(1);

      release?.();
      await waitFor(() => expect(login).toHaveBeenCalledTimes(1));
    });
  });

  describe('while a sign-in is in flight', () => {
    it('disables the form and says what it is doing', () => {
      useAuthMock.mockReturnValue(authState({ isLoading: true }));

      renderForm();

      expect(screen.getByRole('button', { name: /در حال ورود/ })).toBeDisabled();
      expect(screen.getByLabelText(/^شناسه سازمانی/)).toBeDisabled();
    });
  });

  describe('when the platform did not answer', () => {
    it('omits the demo box rather than guessing', async () => {
      installFetch(null);
      useAuthMock.mockReturnValue(authState());

      renderForm();

      // The form itself still works — it is the one thing on the page that must.
      expect(screen.getByLabelText(/^شناسه سازمانی/)).toBeInTheDocument();
      await waitFor(() => expect(screen.queryByTestId('login-demo-credentials')).toBeNull());
      // ...and the remember-me control (the form's only checkbox) refuses to promise a session the
      // platform never offered.
      expect(screen.getByRole('checkbox')).toBeDisabled();
    });
  });
});
