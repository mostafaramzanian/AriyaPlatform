import { act, render, screen, waitFor } from '@testing-library/react';

import { AuthProvider, useAuth } from '../AuthProvider';

/**
 * `AuthProvider` — THE SESSION, AND WHO OWNS IT.
 *
 * WHAT WAS MEASURED ON STAGING, IN A REAL BROWSER, BEFORE THIS SUITE EXISTED. A sign-in completed
 * (`POST /api/v1/auth/login` 200, tokens stored, `/api/v1/me/preferences` 200, `/ws/messaging` 101 —
 * so the provider HAD become authenticated) and the browser then sat on `/login` with the form still
 * on screen. A second run did the same thing and landed on `/home`. The difference between the runs was
 * a session HYDRATION that was still awaiting its refresh when the form was submitted: this provider is
 * mounted above the router, so signing in does not remount it, and the hydration's older conclusion was
 * written over the newer sign-in — deleting the fresh tokens on its failure branch.
 *
 * The three behaviours that follow from that measurement are what this file pins:
 *
 *   1. A hydration that finishes after a newer sign-in changes NOTHING. (`currentSessionEpoch` moves
 *      when the session changes hands; a stale operation is not allowed to write.)
 *   2. A hydration that throws leaves the provider NOT LOADING. `isLoading` is what `CoreShell` renders
 *      the «در حال بارگذاری پنل مدیریت...» spinner from, so a rejected hydration used to be an eternal
 *      spinner rather than a sign-in form.
 *   3. A refused sign-in surfaces its refusal and never authenticates.
 */
jest.mock('@/lib/auth-api', () => ({
  ...jest.requireActual('@/lib/auth-api'),
  getAccessToken: jest.fn(),
  getRefreshToken: jest.fn(),
  refreshAccessToken: jest.fn(),
  loginUser: jest.fn(),
  logoutUser: jest.fn(),
  clearAuthTokens: jest.fn(),
}));

const authApi = require('@/lib/auth-api') as {
  getAccessToken: jest.Mock;
  getRefreshToken: jest.Mock;
  refreshAccessToken: jest.Mock;
  loginUser: jest.Mock;
  clearAuthTokens: jest.Mock;
};

/**
 * Let the provider's DEFERRED hydration start.
 *
 * `AuthProvider` defers hydration to a microtask (so its first `setState` is never synchronous inside
 * the effect). A test that bumps the session epoch before that microtask has run would hand the
 * hydration a NEWER epoch than the one it should have captured, and the guard under test would never
 * be exercised. One `act` with a resolved promise puts the ordering back where the browser has it.
 */
async function flushHydrationStart() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

function makeJwt(payload: Record<string, unknown>): string {
  const header = btoa(JSON.stringify({ alg: 'none', typ: 'JWT' }));
  const body = btoa(JSON.stringify(payload));
  return `${header}.${body}.signature`;
}

const VALID_TOKEN = makeJwt({
  sub: 'user-1',
  userId: 'user-1',
  email: 'admin@localhost',
  tokenVersion: 1,
  exp: Math.floor(Date.now() / 1000) + 3600,
});

function Probe() {
  const { isAuthenticated, isLoading, error } = useAuth();
  return (
    <>
      <span data-testid="state">
        {isLoading ? 'loading' : isAuthenticated ? 'authenticated' : 'anonymous'}
      </span>
      <span data-testid="provider-error">{error ?? 'none'}</span>
    </>
  );
}

function LoginProbe() {
  const { login } = useAuth();
  return (
    <button
      type="button"
      onClick={() => {
        void login({ email: 'admin@localhost', password: 'x' });
      }}
    >
      sign-in
    </button>
  );
}
describe('AuthProvider session ownership', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    authApi.getAccessToken.mockReturnValue(null);
    authApi.getRefreshToken.mockReturnValue('stored-refresh');
    authApi.clearAuthTokens.mockImplementation(() => undefined);
  });

  it('does not let a hydration that finishes after a newer sign-in undo it', async () => {
    // The hydration's refresh is on the wire and does not answer yet.
    let releaseRefresh: ((token: string | null) => void) | undefined;
    authApi.refreshAccessToken.mockImplementation(
      () =>
        new Promise<string | null>((resolve) => {
          releaseRefresh = resolve;
        })
    );
    authApi.loginUser.mockResolvedValue({
      accessToken: VALID_TOKEN,
      refreshToken: 'fresh-refresh',
      refreshTokenId: 'fresh-refresh-id',
      expiresIn: 900,
    });

    render(
      <AuthProvider>
        <Probe />
        <LoginProbe />
      </AuthProvider>
    );

    // Mounted and waiting on the hydration — the honest initial state.
    await flushHydrationStart();
    expect(screen.getByTestId('state')).toHaveTextContent('loading');

    // The sign-in completes while the hydration's refresh is still unanswered. `login` claims the
    // session epoch itself, which is the mechanism under test.
    await act(async () => {
      screen.getByRole('button', { name: 'sign-in' }).click();
    });
    await waitFor(() => expect(screen.getByTestId('state')).toHaveTextContent('authenticated'));

    // ...and only NOW does the session's OLD refresh answer, with a refusal.
    await act(async () => {
      releaseRefresh?.(null);
      await Promise.resolve();
    });

    // The sign-in stands, and the tokens the login stored were not cleared by the stale hydration.
    await waitFor(() => expect(screen.getByTestId('state')).toHaveTextContent('authenticated'));
    expect(authApi.clearAuthTokens).not.toHaveBeenCalled();
  });

  it('never leaves the shell loading when hydration fails outright', async () => {
    authApi.refreshAccessToken.mockRejectedValue(new Error('network down'));

    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>
    );

    // The failure is the absence of a session, not an eternal spinner: `CoreShell` renders its
    // «در حال بارگذاری پنل مدیریت...» screen for as long as this stays `loading`.
    await waitFor(() => expect(screen.getByTestId('state')).toHaveTextContent('anonymous'));
  });

  it('reports an authenticated session when a valid token is already stored', async () => {
    authApi.getAccessToken.mockReturnValue(VALID_TOKEN);

    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>
    );

    await waitFor(() => expect(screen.getByTestId('state')).toHaveTextContent('authenticated'));
    expect(authApi.refreshAccessToken).not.toHaveBeenCalled();
  });

  it('surfaces a refused sign-in, and a settled hydration cannot clear the message', async () => {
    authApi.refreshAccessToken.mockResolvedValue(null);
    authApi.loginUser.mockRejectedValue(new Error('نام کاربری یا رمز عبور نادرست است.'));

    function RefusalProbe() {
      const { login, error, isAuthenticated } = useAuth();
      return (
        <>
          <button
            type="button"
            onClick={() => {
              void login({ email: 'admin@localhost', password: 'wrong' }).catch(() => undefined);
            }}
          >
            sign-in
          </button>
          <span data-testid="refusal">{error ?? 'none'}</span>
          <span data-testid="auth">{isAuthenticated ? 'yes' : 'no'}</span>
        </>
      );
    }

    render(
      <AuthProvider>
        <RefusalProbe />
      </AuthProvider>
    );

    // The hydration settles first... (this is the state the sign-in page is reached in)
    await waitFor(() => expect(screen.getByTestId('auth')).toHaveTextContent('no'));

    await act(async () => {
      screen.getByRole('button', { name: 'sign-in' }).click();
    });

    await waitFor(() =>
      expect(screen.getByTestId('refusal')).toHaveTextContent('نام کاربری یا رمز عبور نادرست است.')
    );
    expect(screen.getByTestId('auth')).toHaveTextContent('no');
  });
});
