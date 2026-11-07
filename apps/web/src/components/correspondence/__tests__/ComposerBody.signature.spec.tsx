import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { ComposerBody, type ComposerState } from '../ComposerBody';

/**
 * THE VISIBLE HALF OF THE STORED-SIGNATURE FAILURE.
 *
 * `CorrNewLetterView.signature.spec.tsx` pins the lifecycle (`loading → ready | missing | failed`, with a
 * retry that re-runs only the lookup). This file pins what the operator actually SEES, because the
 * previous behaviour — `.catch(() => undefined)` — was invisible by construction: a lookup that timed out
 * left the card looking exactly like an account with no signature, and the letter that followed carried
 * `signatureId: null`.
 *
 * The rule the assertions encode: `failed` is announced, with the consequence stated and a retry offered;
 * `missing` and `idle` say nothing at all, because there is nothing wrong to report.
 */
jest.mock('@/lib/calendar-api', () => ({
  ...jest.requireActual('@/lib/calendar-api'),
  getCalendarToday: jest.fn(() => Promise.resolve(null)),
}));

function composerState(overrides: Partial<ComposerState> = {}): ComposerState {
  const noop = () => undefined;
  return {
    subject: '',
    setSubject: noop,
    category: 'GENERAL',
    setCategory: noop,
    urgency: 'NORMAL',
    setUrgency: noop,
    classification: 'NORMAL',
    setClassification: noop,
    letterDate: '',
    setLetterDate: noop,
    letterNumber: '',
    setLetterNumber: noop,
    toIds: [],
    setToIds: noop,
    ccIds: [],
    setCcIds: noop,
    bccIds: [],
    setBccIds: noop,
    showBcc: false,
    setShowBcc: noop,
    body: '<p>متن</p>',
    setBody: noop,
    signatureUrl: null,
    setSignatureUrl: noop,
    scheduledAtDate: null,
    setScheduledAtDate: noop,
    scheduledAtTime: '',
    setScheduledAtTime: noop,
    ...overrides,
  };
}

function renderComposer(props: {
  signatureLookupState?: 'idle' | 'loading' | 'ready' | 'missing' | 'failed';
  onRetrySignatureLookup?: () => void;
}) {
  return render(
    <ComposerBody
      letter={null}
      state={composerState()}
      validationError={null}
      error={null}
      isBusy={false}
      onSaveDraft={() => undefined}
      onSend={() => undefined}
      onCancel={() => undefined}
      signatureLookupState={props.signatureLookupState}
      onRetrySignatureLookup={props.onRetrySignatureLookup}
    />
  );
}

describe('ComposerBody stored-signature notice', () => {
  it('announces a failed lookup, states the consequence, and offers a retry', async () => {
    const retry = jest.fn();
    renderComposer({ signatureLookupState: 'failed', onRetrySignatureLookup: retry });

    expect(screen.getByRole('status')).toHaveTextContent(
      'امضای ذخیره‌شدهٔ شما خوانده نشد؛ نامه بدون آن ارسال می‌شود.'
    );

    await userEvent.setup().click(screen.getByRole('button', { name: 'تلاش دوباره' }));
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it('says nothing when the account simply has no signature', () => {
    renderComposer({ signatureLookupState: 'missing' });

    expect(screen.queryByRole('status')).toBeNull();
  });

  it('says nothing before the lookup has answered either', () => {
    renderComposer({ signatureLookupState: 'loading' });

    expect(screen.queryByRole('status')).toBeNull();
  });
});
