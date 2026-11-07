import '@testing-library/jest-dom';

/**
 * NO TEST MAY MAKE A REAL SOCKET-CREDENTIAL REQUEST.
 *
 * The realtime transport mints a ONE-USE TICKET over authenticated HTTP before it opens a socket
 * (`corePost('/messaging/socket-tickets')`). Every page-level realtime spec mounts the provider and
 * then drives frames through a fake `WebSocket`, so without this the issuance would be a genuine
 * network call: in jsdom it fails — loudly in some specs, and silently as "the socket was never
 * constructed" in others, which is the worse of the two.
 *
 * Answered here rather than in fifteen spec files because the property is global: a unit test must
 * never depend on an API being reachable. A spec that needs a specific ticket, a slower answer or a
 * failure re-mocks `corePost` itself, exactly as it would for any other HTTP call.
 */
jest.mock('@/lib/core-http', () => ({
  ...jest.requireActual('@/lib/core-http'),
  corePost: jest.fn(async () => ({ ticket: 'test-socket-ticket', expiresIn: 30 })),
}));

// jsdom does not implement matchMedia; the Core UI responsive hooks rely on it.
if (typeof window !== 'undefined' && !window.matchMedia) {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: (query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      addListener: () => undefined,
      removeListener: () => undefined,
      dispatchEvent: () => false,
    }),
  });
}

