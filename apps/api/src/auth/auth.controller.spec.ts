import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { SsoAuthorizationService } from './sso-authorization.service';
import { LoginRequest, PassportLoginUser } from './auth.types';

/**
 * THE WIRING TEST — the gap this phase closes.
 *
 * `AuthService.login` has understood "remember me" for a while and has its own test for it, but
 * NOTHING read the flag out of a request: passport's local strategy only looks at
 * `email`/`password`, so a client could send `rememberMe: true` and be silently ignored. The
 * checkbox on the sign-in page created no tracked session while the page promised one. These
 * claims are about the three lines that close that gap.
 */
function build() {
  const login = jest.fn().mockResolvedValue({ accessToken: 'token' });
  const service = { login } as unknown as AuthService;
  const sso = { resolve: jest.fn() } as unknown as SsoAuthorizationService;
  const controller = new AuthController(service, sso);

  return { controller, login, sso };
}

function loginRequest(body: Record<string, unknown>): LoginRequest {
  return {
    user: { id: 'super-admin-user', email: 'admin@localhost' } as PassportLoginUser,
    body,
    headers: {},
    socket: { remoteAddress: '127.0.0.1' },
  } as unknown as LoginRequest;
}

describe('AuthController.login', () => {
  it('passes an explicit rememberMe=true through to the auth service', async () => {
    const { controller, login } = build();

    await controller.login(
      loginRequest({ email: 'a@b.ir', password: 'x'.repeat(8), rememberMe: true })
    );

    expect(login).toHaveBeenCalledWith(expect.anything(), expect.anything(), true);
  });

  it('passes a missing flag as false, never as undefined coercion', async () => {
    const { controller, login } = build();

    await controller.login(loginRequest({ email: 'a@b.ir', password: 'x'.repeat(8) }));

    expect(login).toHaveBeenCalledWith(expect.anything(), expect.anything(), false);
  });

  it('does not read "false" as consent', async () => {
    const { controller, login } = build();

    await controller.login(
      loginRequest({ email: 'a@b.ir', password: 'x'.repeat(8), rememberMe: 'false' })
    );

    expect(login.mock.calls[0][2]).toBe(false);
  });

  it('still reports the client IP it always did', async () => {
    const { controller, login } = build();

    await controller.login(loginRequest({ email: 'a@b.ir', password: 'x'.repeat(8) }));

    expect(login.mock.calls[0][1]).toBe('127.0.0.1');
  });

  it('survives a request whose body is absent', async () => {
    const { controller, login } = build();
    const req = loginRequest({});
    delete (req as { body?: unknown }).body;

    await controller.login(req);

    expect(login).toHaveBeenCalledWith(expect.anything(), expect.anything(), false);
  });
});

describe('AuthController.ssoAuthorize', () => {
  it('delegates the provider id to the authorization resolver', () => {
    const { controller, sso } = build();
    (sso.resolve as jest.Mock).mockReturnValue({ provider: 'ldap', configured: false });

    expect(controller.ssoAuthorize('ldap')).toEqual({ provider: 'ldap', configured: false });
    expect(sso.resolve).toHaveBeenCalledWith('ldap');
  });
});

/**
 * THE RECOVERY ROUTES' ROUTING — which channel a body selects.
 *
 * The controller is the only place that maps "the body carries a number" onto "the SMS path", so
 * these assertions are about that map and nothing else: the email path must still be reached by
 * `{ email }` (every existing caller), the SMS path by `{ phone }` (with the number canonicalised
 * before the service sees it), and the two ambiguous bodies must be refused before either.
 */
describe('AuthController password recovery', () => {
  function buildRecovery() {
    const requestPasswordReset = jest.fn().mockResolvedValue(true);
    const requestPasswordResetByPhone = jest.fn().mockResolvedValue(true);
    const resetPassword = jest.fn().mockResolvedValue(true);
    const resetPasswordByPhone = jest.fn().mockResolvedValue(true);
    const service = {
      requestPasswordReset,
      requestPasswordResetByPhone,
      resetPassword,
      resetPasswordByPhone,
    } as unknown as AuthService;
    const controller = new AuthController(service, {} as unknown as SsoAuthorizationService);

    return {
      controller,
      requestPasswordReset,
      requestPasswordResetByPhone,
      resetPassword,
      resetPasswordByPhone,
    };
  }

  it('keeps `{ email }` on the email channel, exactly as before', async () => {
    const channels = buildRecovery();

    await channels.controller.forgotPassword({ email: 'user@example.com' });

    expect(channels.requestPasswordReset).toHaveBeenCalledWith('user@example.com');
    expect(channels.requestPasswordResetByPhone).not.toHaveBeenCalled();
  });

  it('routes `{ phone }` to the SMS channel, canonicalised', async () => {
    const channels = buildRecovery();

    await channels.controller.forgotPassword({ phone: '۰۹۱۲ ۳۴۵ ۶۷۸۹' });

    expect(channels.requestPasswordResetByPhone).toHaveBeenCalledWith('+989123456789');
    expect(channels.requestPasswordReset).not.toHaveBeenCalled();
  });

  it('refuses a body that names both mailboxes before any channel runs', async () => {
    const channels = buildRecovery();

    await expect(
      channels.controller.forgotPassword({ email: 'user@example.com', phone: '09123456789' })
    ).rejects.toThrow('not both');
    expect(channels.requestPasswordReset).not.toHaveBeenCalled();
    expect(channels.requestPasswordResetByPhone).not.toHaveBeenCalled();
  });

  it('routes the reset step by the same rule, so the code is looked up under the same identifier', async () => {
    const channels = buildRecovery();

    await channels.controller.resetPassword({
      phone: '09123456789',
      code: '123456',
      newPassword: 'NewPass123!',
    });
    await channels.controller.resetPassword({
      email: 'user@example.com',
      code: '123456',
      newPassword: 'NewPass123!',
    });

    expect(channels.resetPasswordByPhone).toHaveBeenCalledWith(
      '+989123456789',
      '123456',
      'NewPass123!'
    );
    expect(channels.resetPassword).toHaveBeenCalledWith(
      'user@example.com',
      '123456',
      'NewPass123!'
    );
  });
});
