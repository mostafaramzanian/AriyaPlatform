import { render, screen, within } from '@testing-library/react';

import { ComposerBody, type ComposerState } from '../ComposerBody';

/**
 * THE STICKY ACTION BAR ON A PHONE.
 *
 * Device report (360-392px): "ذخیره به عنوان پیشنویس" broke into three lines inside its own
 * 44px button and the text spilled out of the bar and off the bottom edge of the screen. The
 * row was pinned to `h-[76px]` and could not wrap, so the only thing left to give was the
 * label. These assertions encode the rule that replaced it: the bar grows with its content,
 * the row may take a second line, and a label never breaks — a button moves down whole.
 */
jest.mock('@/lib/calendar-api', () => ({
  ...jest.requireActual('@/lib/calendar-api'),
  getCalendarToday: jest.fn(() => Promise.resolve(null)),
}));

function composerState(): ComposerState {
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
  };
}

function renderComposer() {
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
    />
  );
}

describe('ComposerBody sticky action bar', () => {
  it('lets the row wrap instead of pinning a height it cannot grow out of', () => {
    renderComposer();

    const row = screen.getByTestId('corr-composer-action-row');
    expect(row.className).toContain('flex-wrap');
    expect(row.className).toContain('min-h-[76px]');
    // A fixed height is what clipped the wrapped label; the bar now has a MINIMUM only.
    expect(row.className).not.toMatch(/(^|\s)h-\[76px\]/);
  });

  it('keeps every action label on one unbreakable line', () => {
    renderComposer();

    // The bar holds exactly the three actions; each one must resist shrinking AND wrapping.
    const buttons = within(screen.getByTestId('corr-composer-action-row')).getAllByRole('button');
    expect(buttons).toHaveLength(3);
    for (const button of buttons) {
      expect(button.className).toContain('whitespace-nowrap');
      expect(button.className).toContain('shrink-0');
    }
  });

  it('gives the three actions a wrapping group of their own', () => {
    renderComposer();

    const buttons = within(screen.getByTestId('corr-composer-action-row')).getAllByRole('button');
    const group = buttons[0].parentElement;
    expect(group?.className).toContain('flex-wrap');
    expect(group?.className).toContain('justify-end');
  });
});
