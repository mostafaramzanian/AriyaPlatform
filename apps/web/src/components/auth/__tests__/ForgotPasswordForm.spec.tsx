import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { ForgotPasswordForm } from '../ForgotPasswordForm';
import { PasswordResetError, requestPasswordResetCode } from '@/lib/auth-api';

jest.mock('@/lib/auth-api', () => ({
  ...jest.requireActual('@/lib/auth-api'),
  requestPasswordResetCode: jest.fn(),
}));

const requestMock = requestPasswordResetCode as jest.MockedFunction<
  typeof requestPasswordResetCode
>;

/**
 * PHASE PASSWORD-RESET-CODE: step 1 of the flow — ask for a code.
 *
 * WHAT THESE TESTS PIN, and why each one is falsifiable:
 *  1. the form asks for a code and says WHERE to look — but never whether the address exists
 *     (the server does not say either, so the screen must not guess);
 *  2. the address is carried to step 2, because the reset is keyed on ADDRESS + CODE;
 *  3. a refusal names what the user can do about it: retry after a wait on 429, check the
 *     connection otherwise — never an English server sentence, and never a stack.
 */
describe('ForgotPasswordForm', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    requestMock.mockResolvedValue(undefined);
  });

  it('sends the address and then tells the user where the code will arrive', async () => {
    const user = userEvent.setup();
    render(<ForgotPasswordForm />);

    await user.type(screen.getByTestId('forgot-password-email'), 'user@example.com');
    await user.click(screen.getByTestId('forgot-password-submit'));

    await waitFor(() => expect(requestMock).toHaveBeenCalledWith('user@example.com'));

    const sent = await screen.findByTestId('forgot-password-sent');
    // The neutral sentence: it names the CONDITION («اگر این ایمیل ثبت شده باشد»), not the fact.
    expect(sent).toHaveTextContent('اگر این ایمیل در سامانه ثبت شده باشد');
    expect(sent).toHaveTextContent('کد بازیابی رمز عبور');
    expect(sent).not.toHaveTextContent('وجود ندارد');
    expect(sent).not.toHaveTextContent('یافت نشد');
  });

  it('carries the email into step 2, so the user does not retype it', async () => {
    const user = userEvent.setup();
    render(<ForgotPasswordForm />);

    await user.type(screen.getByTestId('forgot-password-email'), 'user@example.com');
    await user.click(screen.getByTestId('forgot-password-submit'));

    const link = await screen.findByTestId('forgot-password-continue');
    expect(link).toHaveAttribute('href', '/reset-password?email=user%40example.com');
  });

  it('explains a rate-limit refusal as something the user can act on', async () => {
    const user = userEvent.setup();
    requestMock.mockRejectedValue(
      new PasswordResetError('Too many requests. Please try again later.', 429),
    );
    render(<ForgotPasswordForm />);

    await user.type(screen.getByTestId('forgot-password-email'), 'user@example.com');
    await user.click(screen.getByTestId('forgot-password-submit'));

    expect(await screen.findByRole('alert')).toHaveTextContent('چند دقیقه بعد دوباره تلاش کنید');
    expect(screen.queryByTestId('forgot-password-sent')).not.toBeInTheDocument();
  });

  it('never shows the server’s English message verbatim', async () => {
    const user = userEvent.setup();
    requestMock.mockRejectedValue(new Error('Internal server error'));
    render(<ForgotPasswordForm />);

    await user.type(screen.getByTestId('forgot-password-email'), 'user@example.com');
    await user.click(screen.getByTestId('forgot-password-submit'));

    const alert = await screen.findByRole('alert');
    expect(alert).not.toHaveTextContent('Internal server error');
    expect(alert).toHaveTextContent('ارسال کد ممکن نشد');
  });

  it('lets the user ask again from the confirmation state', async () => {
    const user = userEvent.setup();
    render(<ForgotPasswordForm />);

    await user.type(screen.getByTestId('forgot-password-email'), 'user@example.com');
    await user.click(screen.getByTestId('forgot-password-submit'));
    await screen.findByTestId('forgot-password-sent');

    await user.click(screen.getByTestId('forgot-password-retry'));

    // Back to the form with the address still there — a second send is one click away.
    expect(screen.getByTestId('forgot-password-email')).toHaveValue('user@example.com');
    expect(requestMock).toHaveBeenCalledTimes(1);
  });
});