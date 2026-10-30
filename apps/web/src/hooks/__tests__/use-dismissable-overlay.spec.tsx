import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { useDismissableOverlay } from '../use-dismissable-overlay';

/**
 * THE PLATFORM POPUP RULE (docs/PLATFORM-POPUP-DISMISSAL.md): Escape and a click on the
 * EMPTY area around a popup both close it, a click INSIDE it never does, and while a
 * request is in flight neither does. This spec pins the half of the rule that is shared
 * code — the LIFO stack that keeps one `Esc` from unwinding two popups at once.
 *
 * The pane below is deliberately minimal: a backdrop (which receives `backdropProps`) with
 * one child standing in for "the panel". Real surfaces spread the same props on the same
 * shape, so what holds here holds for them.
 */
function Pane({
  open,
  disabled = false,
  onDismiss,
  testId = 'pane',
}: {
  open: boolean;
  disabled?: boolean;
  onDismiss: () => void;
  testId?: string;
}) {
  const { backdropProps } = useDismissableOverlay({ open, disabled, onDismiss });
  if (!open) return null;
  return (
    <div data-testid={testId} {...backdropProps}>
      <p data-testid={`${testId}-panel`}>محتوای پاپآپ</p>
    </div>
  );
}

describe('useDismissableOverlay', () => {
  it('closes on Escape, and only while it is open', async () => {
    const user = userEvent.setup();
    const first = jest.fn();
    const view = render(<Pane open={false} onDismiss={first} />);

    // A closed surface registers no layer: Escape belongs to whatever is open.
    await user.keyboard('{Escape}');
    expect(first).not.toHaveBeenCalled();

    view.rerender(<Pane open onDismiss={first} />);
    await user.keyboard('{Escape}');
    expect(first).toHaveBeenCalledTimes(1);
  });

  it('dismisses on a click on the backdrop, and never on a click inside the panel', async () => {
    const user = userEvent.setup();
    const onDismiss = jest.fn();
    render(<Pane open onDismiss={onDismiss} />);

    await user.click(screen.getByTestId('pane-panel'));
    expect(onDismiss).not.toHaveBeenCalled();

    // `fireEvent` dispatches ON the backdrop itself — the empty area, not the panel.
    fireEvent.click(screen.getByTestId('pane'));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it('honours `disabled`: an in-flight request is not unwound by either path', async () => {
    const user = userEvent.setup();
    const onDismiss = jest.fn();
    render(<Pane open disabled onDismiss={onDismiss} />);

    await user.keyboard('{Escape}');
    fireEvent.click(screen.getByTestId('pane'));

    expect(onDismiss).not.toHaveBeenCalled();
  });

  it('lets only the TOPMOST layer react, so one Escape unwinds one popup', async () => {
    const user = userEvent.setup();
    const outer = jest.fn();
    const inner = jest.fn();
    const view = render(
      <>
        <Pane open onDismiss={outer} testId="outer" />
        <Pane open onDismiss={inner} testId="inner" />
      </>
    );

    await user.keyboard('{Escape}');
    expect(inner).toHaveBeenCalledTimes(1);
    // The surface underneath stays exactly where it was.
    expect(outer).not.toHaveBeenCalled();

    // With the inner layer gone, the next Escape belongs to the outer one.
    view.rerender(
      <>
        <Pane open onDismiss={outer} testId="outer" />
        <Pane open={false} onDismiss={inner} testId="inner" />
      </>
    );
    await user.keyboard('{Escape}');
    expect(outer).toHaveBeenCalledTimes(1);
    expect(inner).toHaveBeenCalledTimes(1);
  });

  it('unregisters on unmount: no stale handler survives its surface', async () => {
    const user = userEvent.setup();
    const onDismiss = jest.fn();
    const view = render(<Pane open onDismiss={onDismiss} />);

    view.unmount();
    await user.keyboard('{Escape}');

    expect(onDismiss).not.toHaveBeenCalled();
  });
});
