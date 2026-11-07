'use client';

import * as React from 'react';
import {
  UserSession,
  beginSessionEpoch,
  clearAuthTokens,
  currentSessionEpoch,
  getAccessToken,
  getRefreshToken,
  isTokenExpired,
  loginUser,
  logoutUser,
  LoginRequest,
  parseJwt,
  refreshAccessToken,
  SESSION_EXPIRED_EVENT,
} from '@/lib/auth-api';

interface AuthState {
  user: UserSession | null;
  isLoading: boolean;
  error: string | null;
  isAuthenticated: boolean;
  /**
   * WHY THE USER IS LOOKING AT THE SIGN-IN FORM AGAIN.
   *
   * Separate from `error`, and that separation is the fix for a real report. `error` belongs to a
   * sign-in ATTEMPT and is cleared the moment the provider hydrates; this field belongs to a session
   * that ENDED under the user's feet — a refused refresh, a 401 the server answered after a
   * successful refresh, a token this client could not read. Those paths returned the visitor to
   * `/login` with a fresh, empty form and no message at all, which was reported exactly as it looks:
   * "I enter the password, it does not log me in, and it shows no error." The reason was invisible
   * because nothing ever wrote it down.
   *
   * OPTIONAL IN THE TYPE, ALWAYS PRESENT IN THIS PROVIDER. The provider writes it on every state
   * transition (see `initialState`), and consumers read `error ?? sessionEndedMessage`. It is optional
   * so that the many provider-shaped test doubles in this app — which fake `useAuth` rather than mount
   * this component — stay valid without carrying a field they never exercise.
   */
  sessionEndedMessage?: string | null;
}

/** What a person reads when the session was ended for them rather than by them. */
const SESSION_ENDED_MESSAGE = 'نشست شما پایان یافت. لطفاً دوباره وارد شوید.';

interface AuthContextValue extends AuthState {
  login: (credentials: LoginRequest) => Promise<void>;
  logout: () => Promise<void>;
  clearError: () => void;
}

const AuthContext = React.createContext<AuthContextValue | undefined>(undefined);

export function useAuth(): AuthContextValue {
  const context = React.useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used inside AuthProvider');
  }
  return context;
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [state, setState] = React.useState<AuthState>({
    user: null,
    isLoading: true,
    error: null,
    isAuthenticated: false,
    sessionEndedMessage: null,
  });

  const hydrateSession = React.useCallback(async () => {
    /*
     * A credential that was present and is now unusable is a session that ENDED, and the person is
     * entitled to be told. A visitor who never had one simply has no session, and telling them
     * "your session ended" would be false — so the two cases are distinguished BEFORE the tokens are
     * dropped, which is the only moment that knows the difference.
     */
    const hadCredential = Boolean(getAccessToken() || getRefreshToken());

    /*
     * WHO OWNS THE SESSION WHEN THIS FINISHES.
     *
     * Hydration runs once, on mount, and it awaits a network call. A person can submit the sign-in
     * form while that call is still on the wire — and this provider is mounted ABOVE the router, so
     * the sign-in does not remount it. Before this guard, hydration then wrote its own older
     * conclusion over the successful login (and, on its failure branch, deleted the tokens the login
     * had just stored). That is the measured defect behind "the sign-in worked but the page stayed on
     * /login": `POST /auth/login` 200, tokens stored, `/api/v1/me/preferences` 200, `/ws/messaging`
     * 101 — and the form still on screen.
     *
     * The epoch is captured BEFORE the first await and re-checked before every write, so this
     * hydration can only ever report on a session that is still the current one.
     */
    const epochAtStart = currentSessionEpoch();

    try {
      let token = getAccessToken();
      if (token && isTokenExpired(token)) {
        token = (await refreshAccessToken()) ?? null;
      } else if (!token) {
        token = (await refreshAccessToken()) ?? null;
      }

      if (currentSessionEpoch() !== epochAtStart) return;

      if (token && !isTokenExpired(token)) {
        const user = parseJwt(token);
        setState({
          user,
          isAuthenticated: !!user,
          isLoading: false,
          error: null,
          sessionEndedMessage: null,
        });
        return;
      }

      clearAuthTokens();
      setState((prev) => ({
        ...prev,
        user: null,
        isAuthenticated: false,
        isLoading: false,
        error: null,
        sessionEndedMessage: hadCredential ? SESSION_ENDED_MESSAGE : prev.sessionEndedMessage,
      }));
    } catch {
      /*
       * A HYDRATION THAT THROWS MUST NOT LEAVE THE SHELL LOADING FOREVER.
       *
       * The refresh path swallows transport failures, so this is the belt to that braces: an unexpected
       * throw here would leave `isLoading` `true` for the life of the tab, and `CoreShell` renders
       * exactly one thing in that state — the spinner labelled «در حال بارگذاری پنل مدیریت...». That is
       * the stuck screen reported for `/home/correspondence/new`. An unknown session is not a loading
       * session: the visitor is shown the sign-in form instead of an eternal spinner.
       *
       * Guarded by the same epoch rule as every other write: if the session changed hands while this
       * was failing, the newer owner decides what the person sees.
       */
      if (currentSessionEpoch() !== epochAtStart) return;
      setState((prev) => ({
        ...prev,
        user: null,
        isAuthenticated: false,
        isLoading: false,
      }));
    }
  }, []);

  React.useEffect(() => {
    // Deferred to a microtask: the already-valid-token path of `hydrateSession`
    // reaches `setState` without an intervening await, which would call it
    // synchronously inside the effect body (`react-hooks/set-state-in-effect`).
    // The flag skips the hydration when the provider unmounts first.
    let cancelled = false;
    void Promise.resolve()
      .then(() => {
        if (!cancelled) return hydrateSession();
        return undefined;
      })
      // `hydrateSession` owns its own failure path (and its own epoch check); this only guarantees the
      // deferred call can never surface as an unhandled rejection.
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [hydrateSession]);

  /*
   * Forced sign-out: `auth-api` fires `SESSION_EXPIRED_EVENT` when the session is
   * conclusively dead — a refresh the server refused (the 9h lifetime) or a 401 on a
   * live request. Flipping `isAuthenticated` is all that is needed: `CoreShell`
   * already redirects to `/login` when it becomes false. Only a settled network
   * failure emits nothing (offline ≠ logged out).
   */
  React.useEffect(() => {
    const onSessionExpired = () => {
      setState({
        user: null,
        isAuthenticated: false,
        isLoading: false,
        error: null,
        sessionEndedMessage: SESSION_ENDED_MESSAGE,
      });
    };
    window.addEventListener(SESSION_EXPIRED_EVENT, onSessionExpired);
    return () => window.removeEventListener(SESSION_EXPIRED_EVENT, onSessionExpired);
  }, []);

  const login = React.useCallback(async (credentials: LoginRequest) => {
    /*
     * THE ATTEMPT ITSELF TAKES OWNERSHIP.
     *
     * `loginUser` claims the epoch again when the server confirms the credentials; this first claim
     * covers the window BEFORE that answer, and it exists for two measured reasons:
     *   * a hydration that settles while the credentials are on the wire used to clear the refusal
     *     message the form had just received (its failure branch writes `error: null`);
     *   * on success it would race the new pair into storage.
     * From this line until the attempt is answered, this provider — not a mount-time guess — decides
     * what the session is.
     */
    beginSessionEpoch();
    setState((prev) => ({ ...prev, isLoading: true, error: null }));
    try {
      const { accessToken } = await loginUser(credentials);
      const user = parseJwt(accessToken);
      if (!user) {
        throw new Error('توکن دریافتی نامعتبر بود.');
      }
      setState({
        user,
        isAuthenticated: true,
        isLoading: false,
        error: null,
        // A successful sign-in answers the question the ended-session notice was asking.
        sessionEndedMessage: null,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'ورود انجام نشد.';
      setState((prev) => ({
        ...prev,
        isLoading: false,
        isAuthenticated: false,
        user: null,
        error: message,
      }));
      throw err;
    }
  }, []);

  const logout = React.useCallback(async () => {
    setState((prev) => ({ ...prev, isLoading: true }));
    try {
      await logoutUser();
    } finally {
      clearAuthTokens();
      setState({
        user: null,
        isAuthenticated: false,
        isLoading: false,
        error: null,
        // A deliberate sign-out is not a session that ended for the user, so there is nothing to
        // explain on the form they are about to see.
        sessionEndedMessage: null,
      });
    }
  }, []);

  const clearError = React.useCallback(() => {
    setState((prev) => ({ ...prev, error: null, sessionEndedMessage: null }));
  }, []);

  const value = React.useMemo(
    () => ({
      ...state,
      login,
      logout,
      clearError,
    }),
    [state, login, logout, clearError]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
