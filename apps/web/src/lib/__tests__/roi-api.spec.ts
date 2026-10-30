import { requestRoiEstimate } from '@/lib/roi-api';

/**
 * PHASE 8.3 — the browser → Next → API leg, tested for the property that matters most: a refusal is
 * never reported as a result.
 *
 * `global.fetch` is replaced per test, and nothing here asserts on a log, because the helper is not
 * allowed to write one: an ROI submission is a prospect's cost structure.
 */
describe('requestRoiEstimate (PHASE 8.3)', () => {
  const originalFetch = global.fetch;
  const originalInternal = process.env.INTERNAL_API_URL;

  const submission = { currencyCode: 'IRR', implementationCost: { source: 'NONE' } };

  afterEach(() => {
    global.fetch = originalFetch;
    if (originalInternal === undefined) {
      delete process.env.INTERNAL_API_URL;
    } else {
      process.env.INTERNAL_API_URL = originalInternal;
    }
    jest.restoreAllMocks();
  });

  function mockFetch(response: { ok: boolean; status: number; json?: () => Promise<unknown> } | Error) {
    const fetchMock =
      response instanceof Error
        ? jest.fn().mockRejectedValue(response)
        : jest.fn().mockResolvedValue(response);
    global.fetch = fetchMock as unknown as typeof fetch;
    return fetchMock;
  }

  it('posts to the platform route and returns the computed result on success', async () => {
    const fetchMock = mockFetch({
      ok: true,
      status: 200,
      json: async () => ({ status: 'OPERATIONAL_SAVINGS_ONLY', currencyCode: 'IRR' }),
    });

    const result = await requestRoiEstimate(submission);

    expect(result.ok).toBe(true);
    expect(result.ok && result.result.currencyCode).toBe('IRR');
    expect(fetchMock.mock.calls[0][0]).toContain('/public/roi/estimate');
  });

  it('does not report a result when the API cannot be reached', async () => {
    mockFetch(new Error('connect ECONNREFUSED'));

    const result = await requestRoiEstimate(submission);

    expect(result.ok).toBe(false);
    expect(result.ok === false && result.status).toBe(503);
  });

  it('reports a rejected body as a form problem, a rate limit as a rate limit, and a server fault as a fault', async () => {
    for (const [input, expected] of [
      [422, 422],
      [400, 400],
      [429, 429],
      [503, 503],
      [500, 500],
    ] as const) {
      mockFetch({ ok: false, status: input });

      const result = await requestRoiEstimate(submission);

      expect(result.ok).toBe(false);
      expect(result.ok === false && result.status).toBe(expected);
    }
  });

  it('uses INTERNAL_API_URL when the operator configures a server-to-server base', async () => {
    process.env.INTERNAL_API_URL = 'http://api:3001/api/v1';
    const fetchMock = mockFetch({ ok: true, status: 200, json: async () => ({}) });

    await requestRoiEstimate(submission);

    expect(fetchMock.mock.calls[0][0]).toBe('http://api:3001/api/v1/public/roi/estimate');
  });
});
