import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import AuditModal from '../AuditModal';

/**
 * THE PLATFORM POPUP RULE (docs/PLATFORM-POPUP-DISMISSAL.md) on the decision-log modal,
 * which had NEITHER dismissal path before the rule was centralised: it could only be left
 * through its own «بستن» button.
 */
describe('AuditModal — platform dismissal rule', () => {
  it('renders nothing while closed', () => {
    render(<AuditModal open={false} onClose={jest.fn()} />);

    expect(screen.queryByText('نمونهٔ لاگ تصمیم')).not.toBeInTheDocument();
  });

  it('closes on Escape', async () => {
    const user = userEvent.setup();
    const onClose = jest.fn();
    render(<AuditModal open onClose={onClose} />);

    await user.keyboard('{Escape}');

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('closes on a click on the empty area, and never on a click inside the card', async () => {
    const user = userEvent.setup();
    const onClose = jest.fn();
    const { container } = render(<AuditModal open onClose={onClose} />);

    await user.click(screen.getByText('نمونهٔ لاگ تصمیم'));
    expect(onClose).not.toHaveBeenCalled();

    // `fireEvent` dispatches ON the overlay itself — the empty area, not the card.
    fireEvent.click(container.firstElementChild as HTMLElement);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
