import { CoreApiError } from '../core-http';
import { authenticatedFetch } from '../auth-api';
import { uploadAttachment, uploadSignature } from '../correspondence-api';

/**
 * A FAILED UPLOAD MUST NOT BE REPORTED AS AN EXPIRED SESSION.
 *
 * `authenticatedFetch` rejects before any byte reaches the API in two unrelated situations: it throws
 * `Error('Unauthorized')` LOCALLY when there is no usable token, and the underlying `fetch` rejects
 * (`TypeError`) when the transport itself fails — a blocked request, a refused connection, a dropped
 * tunnel. "Your session expired" is true for the first and a lie for the second, and the lie is not
 * merely cosmetic: it is what a person reports ("it logs me out"), and it is what an engineer then
 * investigates (the auth module) while the real failure sits in the transport.
 *
 * These tests pin the two apart, and pin the part of the POST path that must not change: a server that
 * answers with a status still speaks for itself.
 */

jest.mock('../auth-api', () => ({
  ...jest.requireActual('../auth-api'),
  authenticatedFetch: jest.fn(),
}));

const authenticatedFetchMock = authenticatedFetch as jest.MockedFunction<typeof authenticatedFetch>;

/** A File as the composer hands it over: already decoded, never fetched. */
function signatureFile(): File {
  return new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'signature.png', {
    type: 'image/png',
  });
}

function jsonResponse(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as unknown as Response;
}

describe('correspondence upload failure classification', () => {
  beforeEach(() => {
    authenticatedFetchMock.mockReset();
  });

  it('reports a transport failure as a transport failure, never as a dead session', async () => {
    // The exact rejection Firefox produced for the signature upload before the fix.
    authenticatedFetchMock.mockRejectedValue(
      new TypeError('NetworkError when attempting to fetch resource.')
    );

    const error = await uploadSignature(signatureFile()).catch((err: unknown) => err);

    expect(error).toBeInstanceOf(CoreApiError);
    const failure = error as CoreApiError;
    expect(failure.status).toBe(0);
    expect(failure.status).not.toBe(401);
    expect(failure.message).toBe(
      'ارتباط با سرور برقرار نشد. اتصال شبکه را بررسی کنید و دوباره تلاش کنید.'
    );
    // The browser's own words survive for whoever has to explain the failure later…
    expect(failure.details).toMatchObject({
      transport: true,
      context: '/correspondence/signatures',
      cause: 'NetworkError when attempting to fetch resource.',
    });
  });

  it('still reports a genuinely absent session as 401', async () => {
    // What `authenticatedFetch` throws when the token is gone and the refresh minted nothing.
    authenticatedFetchMock.mockRejectedValue(new Error('Unauthorized'));

    const error = (await uploadSignature(signatureFile()).catch((err: unknown) => err)) as CoreApiError;

    expect(error.status).toBe(401);
    expect(error.message).toBe('نشست شما منقضی شده است. لطفاً دوباره وارد شوید.');
  });

  it('keeps a server status and the server message untouched', async () => {
    authenticatedFetchMock.mockResolvedValue(
      jsonResponse(413, { message: 'حجم فایل بیش از حد مجاز است.' })
    );

    const error = (await uploadAttachment('letter-1', signatureFile()).catch((err: unknown) => err)) as CoreApiError;

    expect(error.status).toBe(413);
    expect(error.message).toBe('حجم فایل بیش از حد مجاز است.');
  });

  it('returns the stored signature on success, without inventing an error', async () => {
    const stored = { id: 'sig-1', url: '/api/v1/correspondence/signatures/me/file', updatedAt: null };
    authenticatedFetchMock.mockResolvedValue(jsonResponse(201, { data: stored }));

    await expect(uploadSignature(signatureFile())).resolves.toMatchObject({ id: 'sig-1' });
    expect(authenticatedFetchMock).toHaveBeenCalledTimes(1);
  });
});
