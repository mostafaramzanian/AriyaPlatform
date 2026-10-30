import { submitPublicLead } from '@/lib/lead-intake';

/**
 * PHASE 8.1 — the browser → Next → API leg, tested for the property that matters most:
 * a refusal is never reported as a success.
 *
 * `global.fetch` is replaced per test. Nothing here asserts on a log, because the helper is not
 * allowed to write one: a lead contains a name, an address and a telephone number.
 */
describe('submitPublicLead (PHASE 8.1)', () => {
  const originalFetch = global.fetch;
  const originalInternal = process.env.INTERNAL_API_URL;

  const submission = {
    name: 'سارا محمدی',
    email: 'sara@example.com',
    leadSource: 'website:request-demo' as const,
  };

  afterEach(() => {
    global.fetch = originalFetch;
    if (originalInternal === undefined) {
      delete process.env.INTERNAL_API_URL;
    } else {
      process.env.INTERNAL_API_URL = originalInternal;
    }
    jest.restoreAllMocks();
  });

  function mockFetch(response: { ok: boolean; status: number } | Error) {
    const fetchMock =
      response instanceof Error
        ? jest.fn().mockRejectedValue(response)
        : jest.fn().mockResolvedValue(response);
    global.fetch = fetchMock as unknown as typeof fetch;
    return fetchMock;
  }

  it('posts the lead to the platform intake and reports success only on a 2xx answer', async () => {
    const fetchMock = mockFetch({ ok: true, status: 202 });

    const result = await submitPublicLead(submission);

    expect(result.ok).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toContain('/public/leads');
    expect(init.method).toBe('POST');
    expect(JSON.parse(String(init.body))).toMatchObject({ email: 'sara@example.com' });
  });

  it('does not report success when the API cannot be reached', async () => {
    mockFetch(new Error('connect ECONNREFUSED'));

    const result = await submitPublicLead(submission);

    expect(result.ok).toBe(false);
    expect(result.message).not.toContain('ثبت شد');
  });

  it('does not report success when the deployment has no configured intake (503)', async () => {
    mockFetch({ ok: false, status: 503 });

    const result = await submitPublicLead(submission);

    expect(result.ok).toBe(false);
    expect(result.status).toBe(503);
    expect(result.message).not.toContain('ثبت شد');
  });

  it('gives a rate-limited visitor their own explanation rather than a fake success', async () => {
    mockFetch({ ok: false, status: 429 });

    const result = await submitPublicLead(submission);

    expect(result.ok).toBe(false);
    expect(result.status).toBe(429);
    expect(result.message).toContain('تعداد درخواست‌ها');
  });

  it('reports a rejected body as a form problem, not as a server outage', async () => {
    mockFetch({ ok: false, status: 422 });

    const result = await submitPublicLead(submission);

    expect(result.ok).toBe(false);
    expect(result.status).toBe(422);
    expect(result.message).toContain('اطلاعات فرم');
  });

  it('sends the honeypot under the field name the API expects, and only when it is filled', async () => {
    const fetchMock = mockFetch({ ok: true, status: 202 });

    await submitPublicLead({ ...submission, honeypot: 'https://spam.example' });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toMatchObject({
      companyWebsite: 'https://spam.example',
    });

    fetchMock.mockClear();
    await submitPublicLead(submission);

    const [, secondInit] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(secondInit.body))).not.toHaveProperty('companyWebsite');
  });

  it('uses INTERNAL_API_URL when the operator configures a server-to-server base', async () => {
    process.env.INTERNAL_API_URL = 'http://api:3001/api/v1';
    const fetchMock = mockFetch({ ok: true, status: 202 });

    await submitPublicLead(submission);

    expect(fetchMock.mock.calls[0][0]).toBe('http://api:3001/api/v1/public/leads');
  });
});
