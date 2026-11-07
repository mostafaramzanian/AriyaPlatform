import { CoreApiError, coreDelete, coreGet, corePost } from '@/lib/core-http';
import { authenticatedFetch } from '@/lib/auth-api';

/**
 * `core-http` — THE DIFFERENCE BETWEEN "THE SERVER SAID NO" AND "THE SERVER NEVER ANSWERED".
 *
 * WHAT WAS WRONG. Every Core helper answered ANY failure of `authenticatedFetch` with
 * `CoreApiError('نشست شما منقضی شده است…', 401)`. A timeout, a refused connection, a request the browser
 * refused to send — all of them were reported to the operator, and to whoever was diagnosing the
 * incident, as an authentication problem. Two consequences, both observed on the staging tunnel:
 *
 *   * the operator was told to sign in again because a request did not arrive;
 *   * the 401 shape is what the panel treats as a dead session, so a transport failure could tear the
 *     session down — the opposite of what should happen when the network is the problem.
 *
 * `authenticatedFetch` itself throws exactly one thing of its own: `Error('Unauthorized')`, when no
 * usable token could be minted. That IS an ended session. Everything else is the transport and is
 * reported as `status: 0` — the platform's existing "no HTTP status was ever produced" convention, which
 * no server can imitate.
 */

// THE ONE SUITE THAT TESTS THE REAL MODULE. `jest.setup.ts` answers the socket-ticket exchange
// (`corePost('/messaging/socket-tickets')`) for every page-level realtime spec; here those very
// functions are the subject, so the real implementations must be restored.
jest.unmock('@/lib/core-http');

jest.mock('@/lib/auth-api', () => ({
  ...jest.requireActual('@/lib/auth-api'),
  authenticatedFetch: jest.fn(),
  getAccessToken: jest.fn(() => 'token'),
}));

const fetchMock = authenticatedFetch as jest.MockedFunction<typeof authenticatedFetch>;

describe('core-http transport classification', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('reports a timeout as a transport failure, not as an expired session', async () => {
    fetchMock.mockRejectedValue(
      Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' })
    );

    const failure = await coreGet('/anything').catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(CoreApiError);
    expect((failure as CoreApiError).status).toBe(0);
    expect((failure as CoreApiError).message).toContain('ارتباط با سرور برقرار نشد');
    expect((failure as CoreApiError).details).toMatchObject({ transport: true });
  });

  it('reports a refused connection as a transport failure on every helper', async () => {
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));

    const deleteFailure = await coreDelete('/x').catch((error: unknown) => error);
    const postFailure = await corePost('/x', {}).catch((error: unknown) => error);

    expect((deleteFailure as CoreApiError).status).toBe(0);
    expect((postFailure as CoreApiError).status).toBe(0);
  });

  it('keeps a genuinely ended session at 401', async () => {
    // The one error `authenticatedFetch` raises itself: no token could be minted, so the session IS over.
    fetchMock.mockRejectedValue(new Error('Unauthorized'));

    const failure = await coreGet('/anything').catch((error: unknown) => error);

    expect((failure as CoreApiError).status).toBe(401);
    expect((failure as CoreApiError).details).toBeUndefined();
  });

  it('still reports the server’s own refusal verbatim', async () => {
    fetchMock.mockResolvedValue({
      ok: false,
      status: 403,
      json: async () => ({ message: 'forbidden-detail' }),
    } as unknown as Response);

    const failure = await coreGet('/anything').catch((error: unknown) => error);

    expect((failure as CoreApiError).status).toBe(403);
    expect((failure as CoreApiError).details).toEqual({ message: 'forbidden-detail' });
  });
});
