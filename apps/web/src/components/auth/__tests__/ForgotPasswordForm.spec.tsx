import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { ForgotPasswordForm } from '../ForgotPasswordForm';
import { LoginSurfaceProvider } from '../LoginSurfaceProvider';
import { PasswordResetError, requestPasswordResetCode } from '@/lib/auth-api';
import type { LoginSurface, LoginSurfaceRecovery } from '@/lib/login-surface-api';

jest.mock('@/lib/auth-api', () => ({
  ...jest.requireActual('@/lib/auth-api'),
  requestPasswordResetCode: jest.fn(),
}));

const requestMock = requestPasswordResetCode as jest.MockedFunction<
  typeof requestPasswordResetCode
>;

/**
 * PHASE PASSWORD-RECOVERY-CHANNELS: step 1 of the flow — ask for a code, on either channel.
 *
 * WHAT THESE TESTS PIN, and why each one is falsifiable:
 *
 *  1. the EMAIL channel still sends `{ email }` to the real endpoint — the compatibility promise of
 *     the whole change, and the reason the design's `setTimeout` simulation is gone;
 *  2. the TAB ROW is the API's channel list. A deployment that publishes `['email']` draws no SMS tab
 *     at all, which is the difference between "the design has two tabs" and "this deployment can
 *     deliver a text";
 *  3. the SMS tab sends `{ phone }` with Latin digits — the same normalisation the code field gets,
 *     because the design's own placeholder is written in Persian numerals;
 *  4. the TEN-MINUTE CLAIM is the server's number, proved by changing it: a surface that says seven
 *     minutes makes the sentence say seven;
 *  5. the confirmation names the CONDITION («اگر … ثبت شده باشد») and never the fact, so the screen
 *     cannot leak which mailboxes exist;
 *  6. the resend is the server's cooldown, counted down beside the button, because a second send
 *     inside the window would be ignored server-side;
 *  7. a refusal is ONE sentence the person can act on — never the server's English, never a stack.
 */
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
  providers: [],
  demo: { enabled: false, identity: null, password: null },
  version: { suite: '1.0.0', api: 'v1' },
  recovery: { channels: ['email', 'sms'], codeTtlMinutes: 10, resendCooldownSeconds: 60 },
};

function installFetch(recovery: LoginSurfaceRecovery | 'offline' = SURFACE.recovery) {
  const fetchMock = jest.fn(async (input: RequestInfo | URL) => {
    if (String(input).includes('/login-surface')) {
      if (recovery === 'offline') throw new Error('network down');
      return {
        ok: true,
        status: 200,
        json: async () => ({ ...SURFACE, recovery }),
      } as Response;
    }
    return { ok: false, status: 404, json: async () => ({}) } as Response;
  });

  global.fetch = fetchMock;
  return fetchMock;
}

function renderForm() {
  return render(
    <LoginSurfaceProvider>
      <ForgotPasswordForm />
    </LoginSurfaceProvider>
  );
}

/** The form is interactive once the surface call has landed. */
async function surfaceArrived() {
  await screen.findByTestId('forgot-password-email');
  await waitFor(() => expect(global.fetch).toHaveBeenCalled());
}

describe('ForgotPasswordForm', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    requestMock.mockResolvedValue(undefined);
  });

  it('sends the address through the API and confirms where the code went', async () => {
    installFetch();
    const user = userEvent.setup();
    renderForm();
    await surfaceArrived();

    await user.type(screen.getByTestId('forgot-password-email'), 'user@example.com');
    await user.click(screen.getByTestId('forgot-password-submit'));

    await waitFor(() => expect(requestMock).toHaveBeenCalledWith({ email: 'user@example.com' }));

    const sent = await screen.findByTestId('forgot-password-sent');
    // The neutral sentence: it names the CONDITION, not the fact.
    expect(sent).toHaveTextContent('اگر این نشانی ایمیل در سامانه ثبت شده باشد');
    expect(sent).not.toHaveTextContent('وجود ندارد');
    expect(sent).not.toHaveTextContent('یافت نشد');
  });

  it('draws exactly the channels the deployment publishes — no dead SMS tab', async () => {
    installFetch({ channels: ['email'], codeTtlMinutes: 10, resendCooldownSeconds: 60 });
    renderForm();
    await surfaceArrived();
    await screen.findByTestId('forgot-password-email');
    expect(screen.queryByTestId('recovery-methods')).not.toBeInTheDocument();
    expect(screen.queryByTestId('forgot-password-tab-sms')).not.toBeInTheDocument();
  });

  it('sends the mobile number on the SMS channel, with Latin digits', async () => {
    installFetch();
    const user = userEvent.setup();
    renderForm();
    await surfaceArrived();

    await user.click(await screen.findByTestId('forgot-password-tab-sms'));
    await user.type(screen.getByTestId('forgot-password-phone'), '۰۹۱۲۳۴۵۶۷۸۹');
    await user.click(screen.getByTestId('forgot-password-submit'));

    await waitFor(() => expect(requestMock).toHaveBeenCalledWith({ phone: '09123456789' }));
    const sent = await screen.findByTestId('forgot-password-sent');
    expect(sent).toHaveTextContent('شمارهٔ همراه');
    expect(sent).toHaveTextContent('پیامک');
  });

  it('states the code’s lifetime from the SERVER, not from the design’s copy', async () => {
    installFetch({ channels: ['email', 'sms'], codeTtlMinutes: 7, resendCooldownSeconds: 30 });
    const user = userEvent.setup();
    renderForm();
    await surfaceArrived();

    await user.type(screen.getByTestId('forgot-password-email'), 'user@example.com');
    await user.click(screen.getByTestId('forgot-password-submit'));

    const sent = await screen.findByTestId('forgot-password-sent');
    expect(sent).toHaveTextContent('اعتبار کد: ۷ دقیقه');
    expect(sent).not.toHaveTextContent('۱۰ دقیقه');
  });

  it('carries the identifier into step 2, so it is not retyped', async () => {
    installFetch();
    const user = userEvent.setup();
    renderForm();
    await surfaceArrived();

    await user.type(screen.getByTestId('forgot-password-email'), 'user@example.com');
    await user.click(screen.getByTestId('forgot-password-submit'));

    const link = await screen.findByTestId('forgot-password-continue');
    expect(link).toHaveAttribute('href', '/reset-password?email=user%40example.com');
  });

  it('holds the resend for the server’s own cooldown, and counts it down', async () => {
    installFetch({ channels: ['email'], codeTtlMinutes: 10, resendCooldownSeconds: 60 });
    const user = userEvent.setup();
    renderForm();
    await surfaceArrived();

    await user.type(screen.getByTestId('forgot-password-email'), 'user@example.com');
    await user.click(screen.getByTestId('forgot-password-submit'));

    const sent = await screen.findByTestId('forgot-password-sent');
    // The design's success state, driven by the API's answer rather than by a timer.
    expect(screen.getByTestId('forgot-password-submit')).toHaveTextContent('کد تأیید ارسال شد');
    expect(screen.getByTestId('forgot-password-submit')).toBeDisabled();
    expect(sent).toHaveTextContent('اعتبار کد: ۱۰ دقیقه');

    const retry = screen.getByTestId('forgot-password-retry');
    expect(retry).toHaveTextContent('ارسال دوباره تا ۶۰ ثانیه');
    expect(retry).toBeDisabled();
  });

  it('explains a rate-limit refusal as something the person can act on', async () => {
    installFetch();
    requestMock.mockRejectedValue(
      new PasswordResetError('Too many requests. Please try again later.', 429)
    );
    const user = userEvent.setup();
    renderForm();
    await surfaceArrived();

    await user.type(screen.getByTestId('forgot-password-email'), 'user@example.com');
    await user.click(screen.getByTestId('forgot-password-submit'));

    expect(await screen.findByRole('alert')).toHaveTextContent('چند دقیقه بعد دوباره تلاش کنید');
    expect(screen.queryByTestId('forgot-password-sent')).not.toBeInTheDocument();
  });

  it('never shows the server’s English message verbatim', async () => {
    installFetch();
    requestMock.mockRejectedValue(new Error('Internal server error'));
    const user = userEvent.setup();
    renderForm();
    await surfaceArrived();

    await user.type(screen.getByTestId('forgot-password-email'), 'user@example.com');
    await user.click(screen.getByTestId('forgot-password-submit'));

    const alert = await screen.findByRole('alert');
    expect(alert).not.toHaveTextContent('Internal server error');
    expect(alert).toHaveTextContent('ارسال کد ممکن نشد');
  });

  it('leaves the person on the form it can serve when the surface never arrives', async () => {
    installFetch('offline');
    const user = userEvent.setup();
    renderForm();

    await waitFor(() => expect(global.fetch).toHaveBeenCalled());
    // Email only, and no window claimed: the API did not say what the window is.
    expect(screen.queryByTestId('recovery-methods')).not.toBeInTheDocument();

    await user.type(screen.getByTestId('forgot-password-email'), 'user@example.com');
    await user.click(screen.getByTestId('forgot-password-submit'));

    await waitFor(() => expect(requestMock).toHaveBeenCalledWith({ email: 'user@example.com' }));
    const sent = await screen.findByTestId('forgot-password-sent');
    expect(sent).toHaveTextContent('کد یک‌بارمصرف است');
    expect(sent).not.toHaveTextContent('دقیقه');
  });

  it('refuses an address that is not an address, without asking the server', async () => {
    installFetch();
    const user = userEvent.setup();
    renderForm();
    await surfaceArrived();

    await user.type(screen.getByTestId('forgot-password-email'), 'not-an-address');
    await user.click(screen.getByTestId('forgot-password-submit'));

    expect(await screen.findByRole('alert')).toHaveTextContent('نشانی ایمیل معتبر نیست');
    expect(requestMock).not.toHaveBeenCalled();
  });
});
