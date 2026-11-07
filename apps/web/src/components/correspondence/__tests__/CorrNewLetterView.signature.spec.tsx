import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { CorrNewLetterView } from '../CorrNewLetterView';
import { fetchMySignature } from '@/lib/correspondence-api';

/**
 * THE COMPOSER'S ONE OPTIONAL DEPENDENCY, AND THE THREE STATES IT MUST NOT CONFUSE.
 *
 * WHAT WAS WRONG. The sender's stored signature was looked up with `.catch(() => undefined)`. When that
 * lookup failed — a timeout on the public tunnel, a 5xx, a refused connection — the composer could not
 * tell the difference between "this account has no signature" and "the answer never arrived", so it
 * showed an empty slot and let the letter be sent with `signatureId: null`. A technical failure was
 * spent as a business outcome, silently.
 *
 * WHAT IS PINNED HERE:
 *   * a genuine "no signature" answer is `missing` and says nothing;
 *   * a failed lookup is `failed` — the operator is told, and told why it matters;
 *   * the retry re-runs only the lookup, and success clears the warning;
 *   * a late answer from a superseded lookup cannot overwrite a newer one.
 *
 * `ComposerBody` is replaced by a probe that prints the state and exposes the retry: this file is about
 * the VIEW's lifecycle, and the warning's own rendering is covered in `ComposerBody.signature.spec.tsx`.
 */
// The view is a client component that navigates; the App Router context does not exist under jsdom.
jest.mock('next/navigation', () => ({
  useRouter: () => ({
    replace: jest.fn(),
    push: jest.fn(),
    refresh: jest.fn(),
    prefetch: jest.fn(),
  }),
  usePathname: () => '/home/correspondence/new',
  useSearchParams: () => new URLSearchParams(),
}));

jest.mock('../ComposerBody', () => ({
  ComposerBody: ({
    signatureLookupState,
    onRetrySignatureLookup,
  }: {
    signatureLookupState?: string;
    onRetrySignatureLookup?: () => void;
  }) => (
    <div>
      <span data-testid="lookup-state">{signatureLookupState ?? 'none'}</span>
      <button type="button" onClick={() => onRetrySignatureLookup?.()}>
        retry-lookup
      </button>
    </div>
  ),
}));

jest.mock('@/lib/correspondence-api', () => ({
  ...jest.requireActual('@/lib/correspondence-api'),
  fetchMySignature: jest.fn(),
}));

// The composer's calendar prefill is unrelated to this file and would only add noise.
jest.mock('@/lib/calendar-api', () => ({
  ...jest.requireActual('@/lib/calendar-api'),
  getCalendarToday: jest.fn(() => Promise.resolve(null)),
}));

const fetchSignatureMock = fetchMySignature as jest.MockedFunction<typeof fetchMySignature>;

describe('CorrNewLetterView stored-signature lookup', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('reports "missing" — and no warning — when the account genuinely has no signature', async () => {
    fetchSignatureMock.mockResolvedValue(null);

    render(<CorrNewLetterView />);

    await waitFor(() => expect(screen.getByTestId('lookup-state')).toHaveTextContent('missing'));
  });

  it('reports "failed" when the lookup could not be answered', async () => {
    fetchSignatureMock.mockRejectedValue(new Error('transport'));

    render(<CorrNewLetterView />);

    // Not `missing`: an unreadable signature is a different fact, and the operator is told about it.
    await waitFor(() => expect(screen.getByTestId('lookup-state')).toHaveTextContent('failed'));
  });

  it('retries only the lookup, and a success clears the failure', async () => {
    fetchSignatureMock.mockRejectedValueOnce(new Error('transport'));
    fetchSignatureMock.mockResolvedValueOnce({
      id: 'sig-1',
      url: 'https://example.invalid/sig.png',
      fileName: 'signature.png',
      mimeType: 'image/png',
      size: 10,
    } as never);

    render(<CorrNewLetterView />);
    await waitFor(() => expect(screen.getByTestId('lookup-state')).toHaveTextContent('failed'));

    await userEvent.setup().click(screen.getByRole('button', { name: 'retry-lookup' }));

    await waitFor(() => expect(screen.getByTestId('lookup-state')).toHaveTextContent('ready'));
    expect(fetchSignatureMock).toHaveBeenCalledTimes(2);
  });

  it('ignores a late answer from a lookup that was superseded', async () => {
    let releaseFirst: ((value: never) => void) | undefined;
    fetchSignatureMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          releaseFirst = resolve as (value: never) => void;
        })
    );
    fetchSignatureMock.mockResolvedValueOnce({
      id: 'sig-2',
      url: 'https://example.invalid/sig2.png',
      fileName: 'signature.png',
      mimeType: 'image/png',
      size: 10,
    } as never);

    render(<CorrNewLetterView />);
    await waitFor(() => expect(screen.getByTestId('lookup-state')).toHaveTextContent('loading'));

    // A newer lookup starts (the retry), and resolves first.
    await userEvent.setup().click(screen.getByRole('button', { name: 'retry-lookup' }));
    await waitFor(() => expect(screen.getByTestId('lookup-state')).toHaveTextContent('ready'));

    // The older one answers now, with "no signature" — and must not overwrite the newer "ready".
    releaseFirst?.(null as never);
    await waitFor(() => expect(screen.getByTestId('lookup-state')).toHaveTextContent('ready'));
  });
});
