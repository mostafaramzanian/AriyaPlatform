import { render, screen, waitFor } from '@testing-library/react';

import { LOGIN_SURFACE_UNREACHABLE_STATUS, LoginSurface } from '@/lib/login-surface-api';

import { LoginSurfaceProvider, useLoginSurface } from '../LoginSurfaceProvider';

/**
 * ONE READ PER PAGE, AND NEVER A GUESS.
 *
 * The provider is where this page decides what it is allowed to say. Two claims:
 *
 *  1. the badge is LIVE — a frame on the server's stream replaces the state without a reload, which
 *     is what makes the badge evidence rather than decoration;
 *  2. a failed bootstrap publishes "unknown" and leaves the surface ABSENT. It must not synthesize
 *     a session lifetime, a demo credential or a healthy state, because the page's components read
 *     the absence as "say nothing".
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
  // The recovery card's own facts, as the API publishes them: both channels available.
  recovery: { channels: ['email', 'sms'], codeTtlMinutes: 10, resendCooldownSeconds: 60 },
};

class FakeEventSource {
  static instances: FakeEventSource[] = [];
  private listeners = new Map<string, Set<(event: MessageEvent<string>) => void>>();

  constructor(readonly url: string) {
    FakeEventSource.instances.push(this);
  }

  addEventListener(type: string, listener: (event: MessageEvent<string>) => void): void {
    const set = this.listeners.get(type) ?? new Set();
    set.add(listener);
    this.listeners.set(type, set);
  }

  removeEventListener(type: string, listener: (event: MessageEvent<string>) => void): void {
    this.listeners.get(type)?.delete(listener);
  }

  close(): void {
    this.listeners.clear();
  }

  emit(type: string, data: string): void {
    this.listeners.get(type)?.forEach((listener) => listener({ data } as MessageEvent<string>));
  }
}

function Probe() {
  const { surface, status, isLoading, isUnreachable } = useLoginSurface();

  return (
    <div>
      <span data-testid="state">{status.state}</span>
      <span data-testid="label">{status.label}</span>
      <span data-testid="loading">{String(isLoading)}</span>
      <span data-testid="unreachable">{String(isUnreachable)}</span>
      <span data-testid="lifetime">{surface ? surface.session.lifetimeHours : 'absent'}</span>
    </div>
  );
}

describe('LoginSurfaceProvider', () => {
  beforeEach(() => {
    FakeEventSource.instances = [];
    global.EventSource = FakeEventSource as unknown as typeof EventSource;
  });

  it('publishes what the platform answered', async () => {
    global.fetch = jest
      .fn()
      .mockResolvedValue({ ok: true, status: 200, json: async () => SURFACE } as Response);

    render(
      <LoginSurfaceProvider>
        <Probe />
      </LoginSurfaceProvider>
    );

    // Before the answer arrives the page is CHECKING, not claiming health.
    expect(screen.getByTestId('state')).toHaveTextContent('unknown');
    expect(screen.getByTestId('label')).not.toHaveTextContent('سامانه فعال است');

    await waitFor(() => expect(screen.getByTestId('label')).toHaveTextContent('سامانه فعال است'));
    expect(screen.getByTestId('unreachable')).toHaveTextContent('false');
    expect(screen.getByTestId('lifetime')).toHaveTextContent('9');
  });

  it('replaces the state from the server\u2019s stream, without a reload', async () => {
    global.fetch = jest
      .fn()
      .mockResolvedValue({ ok: true, status: 200, json: async () => SURFACE } as Response);

    render(
      <LoginSurfaceProvider>
        <Probe />
      </LoginSurfaceProvider>
    );

    await waitFor(() => expect(screen.getByTestId('state')).toHaveTextContent('operational'));

    FakeEventSource.instances[0].emit(
      'status',
      JSON.stringify({
        state: 'degraded',
        label: 'سامانه با اختلال',
        detail: 'پایگاه داده پاسخ نمی‌دهد.',
        checkedAt: '2026-10-31T00:01:00.000Z',
      })
    );

    await waitFor(() => expect(screen.getByTestId('state')).toHaveTextContent('degraded'));
    expect(screen.getByTestId('label')).toHaveTextContent('سامانه با اختلال');
  });

  it('publishes "unknown" — and NO surface — when the platform did not answer', async () => {
    global.fetch = jest.fn().mockRejectedValue(new Error('network down'));

    render(
      <LoginSurfaceProvider>
        <Probe />
      </LoginSurfaceProvider>
    );

    await waitFor(() => expect(screen.getByTestId('unreachable')).toHaveTextContent('true'));
    expect(screen.getByTestId('state')).toHaveTextContent(LOGIN_SURFACE_UNREACHABLE_STATUS.state);
    expect(screen.getByTestId('lifetime')).toHaveTextContent('absent');
  });

  it('refuses to be used outside the provider, so a missing wrapper is a loud mistake', () => {
    const spy = jest.spyOn(console, 'error').mockImplementation(() => undefined);

    expect(() => render(<Probe />)).toThrow(/LoginSurfaceProvider/);

    spy.mockRestore();
  });
});
