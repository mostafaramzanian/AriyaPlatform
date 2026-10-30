import { render, screen } from '@testing-library/react';
import { CoreHeader } from '../CoreHeader';
import { useRealtimeStatus } from '@/components/providers/RealtimeProvider';

/**
 * Phase 7.24 / B-724-3 (F-724-15): the header surfaces the realtime transport's state.
 *
 * WHAT IS BEING PINNED. One real status, one place: the value comes from the provider that
 * already owns the socket, and the header only renders it — so the two can never disagree.
 * The hook is mocked rather than a socket faked, which is also the strongest available proof
 * that this header opens no connection of its own: with the module mocked there is nothing
 * here that could reach a transport even by accident.
 *
 * FALSIFICATION. The per-state cases fail if a state stops being surfaced or its copy drifts,
 * the `idle` case fails if a badge appears before there is anything true to report, and the
 * palette assertion fails if a recoverable transport state is ever painted as an error.
 */

jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn() }),
  usePathname: () => '/admin',
}));

jest.mock('@/components/providers/RealtimeProvider', () => ({
  useRealtimeStatus: jest.fn(),
  // The bell beside the indicator reads a channel version. Without a provider above it the
  // real hook answers 0, which is exactly what this stand-in returns — the point of the mock
  // is that NO provider (and therefore no socket) exists in this tree at all.
  useRealtimeVersion: jest.fn(() => 0),
}));

const statusMock = jest.mocked(useRealtimeStatus);

function renderHeader() {
  return render(
    <CoreHeader email="admin@test.local" onLogout={jest.fn()} onOpenMobileNav={jest.fn()} />,
  );
}

describe('CoreHeader realtime status', () => {
  afterEach(() => {
    jest.clearAllMocks();
  });

  it.each([
    { status: 'open', label: 'اتصال زنده', tone: 'bg-success' },
    { status: 'connecting', label: 'در حال اتصال زنده', tone: 'bg-warning' },
    { status: 'closed', label: 'اتصال زنده قطع', tone: 'bg-muted-foreground' },
  ] as const)('surfaces $status as $label', ({ status, label, tone }) => {
    statusMock.mockReturnValue(status);
    renderHeader();

    const indicator = screen.getByTestId('core-realtime-status');
    expect(indicator).toHaveAttribute('data-status', status);
    expect(indicator).toHaveAttribute('role', 'status');
    expect(indicator).toHaveTextContent(label);

    const dot = indicator.querySelector('span');
    expect(dot).toHaveClass(tone);
    // The contract F-724-15 exists for: a socket the app reconnects on its own is not an
    // error the user has to act on, so this never uses the destructive palette.
    expect(dot).not.toHaveClass('bg-destructive');
  });

  it('says nothing while no session holds a socket', () => {
    statusMock.mockReturnValue('idle');
    renderHeader();

    // `idle` means nothing was attempted: a badge would claim a connection that never was.
    expect(screen.queryByTestId('core-realtime-status')).not.toBeInTheDocument();
  });

  it('explains the state in a tooltip without alarming the user', () => {
    statusMock.mockReturnValue('closed');
    renderHeader();

    const indicator = screen.getByTestId('core-realtime-status');
    // The closed state promises recovery — automatic retry, then a re-read — because that is
    // what actually happens; it does not ask the user to do anything.
    expect(indicator.getAttribute('title')).toContain('خودکار');

    // The dot is decorative: the adjacent text carries the meaning, so the dot must not be
    // announced a second time.
    expect(indicator.querySelector('span')).toHaveAttribute('aria-hidden', 'true');
  });

  it('keeps the existing header controls intact around it', () => {
    statusMock.mockReturnValue('open');
    renderHeader();

    expect(screen.getByRole('button', { name: /admin@test\.local/ })).toBeInTheDocument();
    expect(screen.getByTestId('core-realtime-status')).toBeInTheDocument();
  });
});