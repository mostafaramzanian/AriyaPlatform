'use client';

import * as React from 'react';

import {
  LOGIN_SURFACE_UNREACHABLE_STATUS,
  LoginSurface,
  LoginSurfaceStatus,
  fetchLoginSurface,
  subscribeLoginSurfaceStatus,
} from '@/lib/login-surface-api';

/**
 * ONE bootstrap read per page, shared by everything that renders an answer from it.
 *
 * WHY A PROVIDER AND NOT A HOOK PER COMPONENT. The badge, the session chip, the SSO panel, the
 * demo box and the version line all read the SAME payload; a hook called in each place would issue
 * one request per component and could leave the page disagreeing with itself mid-flight. The
 * provider makes "what the platform said" a single fact for the whole screen — the same shape the
 * platform already uses for auth, theme and realtime.
 *
 * WHAT IT DELIBERATELY DOES NOT DO: it does not invent values when the read fails. A failed
 * bootstrap leaves `surface` null and the status at "unknown", and the page then renders only what
 * it can verify — no session lifetime, no demo credential, no SSO offer, no encryption claim.
 */

export const LOGIN_SURFACE_CHECKING_STATUS: LoginSurfaceStatus = {
  state: 'unknown',
  label: 'در حال بررسی وضعیت سامانه',
  detail: 'وضعیت سامانه در حال خواندن از سرور است.',
  checkedAt: null,
};

export interface LoginSurfaceValue {
  /** The platform's answer, or null when it did not answer. */
  surface: LoginSurface | null;
  /** Always present: the badge renders on every path, including the failure one. */
  status: LoginSurfaceStatus;
  isLoading: boolean;
  /** True when the bootstrap read failed — the page's own signal to omit what it cannot know. */
  isUnreachable: boolean;
}

const LoginSurfaceContext = React.createContext<LoginSurfaceValue | undefined>(undefined);

export function useLoginSurface(): LoginSurfaceValue {
  const value = React.useContext(LoginSurfaceContext);
  if (!value) {
    throw new Error('useLoginSurface must be used inside LoginSurfaceProvider');
  }
  return value;
}

/**
 * The state alone.
 *
 * The chrome (header badge, footer region) needs one sentence and nothing else, so it takes one
 * sentence — and it does not re-render when the rest of the payload changes.
 */
export function useLoginSurfaceStatus(): LoginSurfaceStatus {
  return useLoginSurface().status;
}

export function LoginSurfaceProvider({ children }: { children: React.ReactNode }) {
  const [value, setValue] = React.useState<LoginSurfaceValue>({
    surface: null,
    status: LOGIN_SURFACE_CHECKING_STATUS,
    isLoading: true,
    isUnreachable: false,
  });

  React.useEffect(() => {
    const controller = typeof AbortController === 'undefined' ? null : new AbortController();
    let cancelled = false;

    fetchLoginSurface(controller?.signal)
      .then((surface) => {
        if (cancelled) return;
        setValue({
          surface,
          status: { ...surface.status },
          isLoading: false,
          isUnreachable: false,
        });
      })
      .catch(() => {
        if (cancelled) return;
        // A refusal and an unreachable API are the SAME fact to this page: it was told nothing.
        // Only the state that is true — "unknown" — is published, never a guess.
        setValue({
          surface: null,
          status: LOGIN_SURFACE_UNREACHABLE_STATUS,
          isLoading: false,
          isUnreachable: true,
        });
      });

    return () => {
      cancelled = true;
      controller?.abort();
    };
  }, []);

  /*
   * The live half. Subscribed unconditionally, including on the failure path: if the API is back
   * before the visitor reloads, the badge says so within one heartbeat. The bootstrap payload is
   * NOT re-fetched here — the stream carries the one value that changes while the page is open, and
   * re-reading the rest would be a second request for data that does not change.
   */
  React.useEffect(
    () =>
      subscribeLoginSurfaceStatus((status) => {
        setValue((previous) => ({ ...previous, status }));
      }),
    []
  );

  const contextValue = React.useMemo(() => value, [value]);

  return (
    <LoginSurfaceContext.Provider value={contextValue}>{children}</LoginSurfaceContext.Provider>
  );
}
