import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { CorrSearchView } from '../CorrSearchView';
import {
  fetchSearchStats,
  searchLetters,
  type CorrSearchItem,
} from '@/lib/correspondence-api';
import { fetchDirectory } from '@/lib/directory-api';

/**
 * PHASE SEARCH-CORRESPONDENCE-13 — the search page's CONTRACT fixes, asserted against the
 * real component.
 *
 * Persian locators are written as escapes so the file's bytes are unambiguous regardless of
 * editor/console encoding, and so a reviewer can see exactly which codepoint is required.
 */

jest.mock('next/navigation', () => ({ useRouter: () => ({ push: jest.fn() }) }));

jest.mock('@/lib/calendar-api', () => ({
  ...jest.requireActual('@/lib/calendar-api'),
  getCalendarToday: jest.fn(() =>
    Promise.resolve({
      date: '1405/07/20',
      jy: 1405,
      jm: 7,
      jd: 20,
      monthName: 'm',
      weekdayName: 'w',
      weekday: 2,
    }),
  ),
}));

// The month grid is API-backed; this suite only needs its onSelect.
jest.mock('@/components/core/CoreJalaliDatePicker', () => ({
  CoreJalaliDatePicker: ({ onSelect }: { onSelect: (date: string) => void }) => (
    <button type="button" data-testid="jalali-picker-stub" onClick={() => onSelect('1405/07/15')}>
      pick
    </button>
  ),
}));

jest.mock('@/lib/correspondence-api', () => ({
  ...jest.requireActual('@/lib/correspondence-api'),
  searchLetters: jest.fn(),
  fetchSearchStats: jest.fn(),
}));

jest.mock('@/lib/directory-api', () => ({
  ...jest.requireActual('@/lib/directory-api'),
  fetchDirectory: jest.fn(),
}));

const searchMock = searchLetters as jest.MockedFunction<typeof searchLetters>;
const statsMock = fetchSearchStats as jest.MockedFunction<typeof fetchSearchStats>;
const directoryMock = fetchDirectory as jest.MockedFunction<typeof fetchDirectory>;

/** «عبارت جستجو» — the free-text search input's aria-label. */
const SEARCH_INPUT_LABEL = '\u0639\u0628\u0627\u0631\u062A\u0020\u062C\u0633\u062A\u062C\u0648';
/** The «اعمال …» apply button (accessible name starts with «اعمال »). */
const APPLY_BUTTON = new RegExp('\u0627\u0639\u0645\u0627\u0644\u0020');
/** «از تاریخ» — the "from date" field control. */
const FROM_DATE_BUTTON = '\u0627\u0632\u0020\u062A\u0627\u0631\u06CC\u062E';
/** Persian digits ۱۲۳۴ (U+06F1..U+06F4), for the true-total assertion. */
const PERSIAN_1234 = '\u06F1\u06F2\u06F3\u06F4';

function row(partial: Partial<CorrSearchItem> = {}): CorrSearchItem {
  return {
    id: 's-1',
    letterNumber: 'AR-1405-00118',
    subject: 'plain subject',
    excerpt: '',
    category: null,
    urgency: 'NORMAL',
    classification: 'NORMAL',
    status: 'SENT',
    letterDate: null,
    sentAt: null,
    createdAt: '2026-01-09T10:00:00Z',
    updatedAt: '2026-01-10T08:00:00Z',
    signed: false,
    attachmentCount: 0,
    firstAttachment: null,
    sender: { id: 'u-1', firstName: 'A', lastName: 'B', email: null, department: null },
    recipients: [],
    ...partial,
  } as CorrSearchItem;
}

beforeEach(() => {
  jest.clearAllMocks();
  window.localStorage.clear();
  searchMock.mockResolvedValue({ items: [row()], hasMore: false, tookMs: 5 });
  statsMock.mockResolvedValue({ total: 1, thisMonth: 1 });
  directoryMock.mockResolvedValue({ items: [], hasMore: false });
});

describe('PHASE 13 — correspondence search contract', () => {
  it('§6.2 shows the SERVER total, not just the page length', async () => {
    // The page carries ONE item while the predicate matches 1234: the header must say ۱۲۳۴.
    searchMock.mockResolvedValue({ items: [row()], hasMore: true, tookMs: 9, total: 1234 });

    render(<CorrSearchView />);

    expect(await screen.findByText(new RegExp(PERSIAN_1234))).toBeInTheDocument();
  });

  it('§6.4 highlights EVERY occurrence of EVERY query word', async () => {
    searchMock.mockResolvedValue({
      items: [row({ subject: 'alpha beta alpha', excerpt: '' })],
      hasMore: false,
    });

    const user = userEvent.setup();
    const { container } = render(<CorrSearchView />);
    await waitFor(() => expect(searchMock).toHaveBeenCalled());

    await user.type(screen.getByLabelText(SEARCH_INPUT_LABEL), 'alpha beta');
    await user.click(screen.getByRole('button', { name: APPLY_BUTTON }));

    // 'alpha' twice and 'beta' once — the Phase 12 build marked at most one of them.
    await waitFor(() =>
      expect(container.querySelectorAll('mark').length).toBeGreaterThanOrEqual(3),
    );
  });

  it('§6.1 restores a preset party filter and sends its id (no DirectoryMember needed)', async () => {
    window.localStorage.setItem(
      'corr-search-presets',
      JSON.stringify([{ name: 'p1', form: { partyId: 'u-9', partyLabel: 'Preset Person' } }]),
    );

    const user = userEvent.setup();
    render(<CorrSearchView />);
    await waitFor(() => expect(searchMock).toHaveBeenCalled());

    await user.click(await screen.findByRole('button', { name: 'p1' }));
    await user.click(screen.getByRole('button', { name: APPLY_BUTTON }));

    await waitFor(() =>
      expect(searchMock).toHaveBeenLastCalledWith(expect.objectContaining({ partyId: 'u-9' })),
    );
  });

  it('§2.3 sends the picked Jalali day as a date KEY, not a UTC-midnight ISO instant', async () => {
    const user = userEvent.setup();
    render(<CorrSearchView />);
    await waitFor(() => expect(searchMock).toHaveBeenCalled());

    await user.click(screen.getByRole('button', { name: FROM_DATE_BUTTON }));
    await user.click(await screen.findByTestId('jalali-picker-stub'));
    await user.click(screen.getByRole('button', { name: APPLY_BUTTON }));

    await waitFor(() =>
      expect(searchMock).toHaveBeenLastCalledWith(
        expect.objectContaining({ dateFrom: '1405/07/15' }),
      ),
    );
  });
});