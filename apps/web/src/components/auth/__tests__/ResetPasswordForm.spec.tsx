import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { ResetPasswordForm } from '../ResetPasswordForm';
import { PasswordResetError, resetPasswordWithCode } from '@/lib/auth-api';

jest.mock('@/lib/auth-api', () => ({
  ...jest.requireActual('@/lib/auth-api'),
  resetPasswordWithCode: jest.fn(),
}));

const pushMock = jest.fn();
const searchParams = new URLSearchParams();

jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: pushMock, replace: jest.fn() }),
  useSearchParams: () => searchParams,
}));

const resetMock = resetPasswordWithCode as jest.MockedFunction<typeof resetPasswordWithCode>;

/**
 * PHASE PASSWORD-RESET-CODE: step 2 — the emailed code and the new password.
 *
 * THE CLAIMS THAT MATTER:
 *  1. the address arrives from step 1 (`?email=`) and stays EDITABLE, because the reset is keyed
 *     on ADDRESS + CODE;
 *  2. the code accepts PERSIAN digits (the platform renders them everywhere) and is sent as
 *     Latin ones;
 *  3. the two things the form can validate are validated LOCALLY (six digits, matching
 *     passwords) and no request is made for either;
 *  4. a refusal is ONE sentence that does not say whether the code was wrong, expired or used —
 *     the endpoint must not become an oracle;
 *  5. success states what happened (password changed, sessions ended) and offers the login page.
 */
describe('ResetPasswordForm', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    resetMock.mockResolvedValue(undefined);
    searchParams.delete('email');
  });

  async function fillForm(values: {
    email?: string;
    code?: string;
    password?: string;
    confirm?: string;
  }) {
    const user = userEvent.setup();
    if (values.email !== undefined) {
      await user.type(screen.getByTestId('reset-password-identifier'), values.email);
    }
    if (values.code !== undefined) {
      await user.type(screen.getByTestId('reset-password-code'), values.code);
    }
    if (values.password !== undefined) {
      await user.type(screen.getByTestId('reset-password-new'), values.password);
    }
    if (values.confirm !== undefined) {
      await user.type(screen.getByTestId('reset-password-confirm'), values.confirm);
    }
    return user;
  }

  it('prefills the email from the previous step and keeps it editable', () => {
    searchParams.set('email', 'user@example.com');
    render(<ResetPasswordForm />);

    const email = screen.getByTestId('reset-password-identifier');
    expect(email).toHaveValue('user@example.com');
    expect(email).not.toHaveAttribute('readonly');
  });

  it('accepts PERSIAN digits for the code and sends LATIN ones', async () => {
    render(<ResetPasswordForm />);
    const user = await fillForm({
      email: 'user@example.com',
      code: '۱۲۳۴۵۶',
      password: 'NewPass123!',
      confirm: 'NewPass123!',
    });

    await user.click(screen.getByTestId('reset-password-submit'));

    await waitFor(() =>
      expect(resetMock).toHaveBeenCalledWith({
        email: 'user@example.com',
        code: '123456',
        newPassword: 'NewPass123!',
      })
    );
  });

  it('refuses an incomplete code locally: submit stays disabled and nothing is sent', async () => {
    render(<ResetPasswordForm />);
    await fillForm({
      email: 'user@example.com',
      code: '123',
      password: 'NewPass123!',
      confirm: 'NewPass123!',
    });

    expect(screen.getByTestId('reset-password-submit')).toBeDisabled();
    expect(resetMock).not.toHaveBeenCalled();
  });

  it('refuses a password mismatch locally, so it never spends a code attempt', async () => {
    render(<ResetPasswordForm />);
    const user = await fillForm({
      email: 'user@example.com',
      code: '123456',
      password: 'NewPass123!',
      confirm: 'NewPass999!',
    });

    await user.click(screen.getByTestId('reset-password-submit'));

    expect(resetMock).not.toHaveBeenCalled();
    expect(screen.queryByTestId('reset-password-done')).not.toBeInTheDocument();
  });

  it('shows ONE honest sentence for a refused code — no oracle for wrong/expired/used', async () => {
    resetMock.mockRejectedValue(new Error('Invalid or expired reset code'));
    render(<ResetPasswordForm />);
    const user = await fillForm({
      email: 'user@example.com',
      code: '000000',
      password: 'NewPass123!',
      confirm: 'NewPass123!',
    });

    await user.click(screen.getByTestId('reset-password-submit'));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('کد وارد‌شده نامعتبر یا منقضی است');
    expect(alert).not.toHaveTextContent('Invalid or expired reset code');
  });

  it('names a rate limit as a wait, not as a wrong code', async () => {
    resetMock.mockRejectedValue(
      new PasswordResetError('Too many requests. Please try again later.', 429)
    );
    render(<ResetPasswordForm />);
    const user = await fillForm({
      email: 'user@example.com',
      code: '123456',
      password: 'NewPass123!',
      confirm: 'NewPass123!',
    });

    await user.click(screen.getByTestId('reset-password-submit'));

    expect(await screen.findByRole('alert')).toHaveTextContent('چند دقیقه بعد دوباره تلاش کنید');
  });

  it('states what changed on success and offers the login page', async () => {
    render(<ResetPasswordForm />);
    const user = await fillForm({
      email: 'user@example.com',
      code: '123456',
      password: 'NewPass123!',
      confirm: 'NewPass123!',
    });

    await user.click(screen.getByTestId('reset-password-submit'));

    const done = await screen.findByTestId('reset-password-done');
    expect(done).toHaveTextContent('رمز عبور شما تغییر کرد');
    expect(done).toHaveTextContent('نشست');

    await user.click(screen.getByTestId('reset-password-go-login'));
    expect(pushMock).toHaveBeenCalledWith('/login');
  });
});
