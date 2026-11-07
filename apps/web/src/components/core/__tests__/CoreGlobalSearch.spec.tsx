import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { CoreGlobalSearch } from '../CoreGlobalSearch';
import { CoreApiError, hasLocalSession } from '@/lib/core-http';
import { globalSearch, type SearchIntentSuggestion, type SearchResponse, type SearchResult } from '@/lib/search-api';

/**
 * Phase 49J: CoreGlobalSearch unit tests.
 *
 * Modelled on `CoreNotificationBell.spec.tsx` — the same mocking shape for
 * `core-http`/`next/navigation`, so a reader can diff the two.
 *
 * WHAT THESE TESTS ARE FOR, beyond rendering: the two properties that carry security
 * weight in this component are (1) a snippet becomes TEXT NODES and never markup, and
 * (2) the degraded banner never states a reason. Both are asserted directly.
 */

const push = jest.fn();

jest.mock('next/navigation', () => ({
  useRouter: () => ({ push, replace: jest.fn() }),
  usePathname: () => '/home',
}));

jest.mock('@/lib/core-http', () => ({
  ...jest.requireActual('@/lib/core-http'),
  hasLocalSession: jest.fn(() => true),
}));

jest.mock('@/lib/search-api', () => ({
  ...jest.requireActual('@/lib/search-api'),
  globalSearch: jest.fn(),
}));

const sessionMock = hasLocalSession as jest.MockedFunction<typeof hasLocalSession>;
const searchMock = globalSearch as jest.MockedFunction<typeof globalSearch>;

function result(overrides: Partial<SearchResult> = {}): SearchResult {
  return {
    sourceType: 'TICKET',
    sourceId: 't1',
    title: 'TCK-1001 — خطا در ورود',
    snippet: 'کاربر نمی‌تواند وارد شود',
    highlights: [],
    score: 0.9,
    matchedBy: { lexical: true, semantic: false },
    timestamp: '2026-08-28T10:00:00.000Z',
    navigation: { href: '/home/support/t1' },
    ...overrides,
  };
}

function response(overrides: Partial<SearchResponse> = {}): SearchResponse {
  return {
    query: 'ورود',
    normalizedQuery: 'ورود',
    results: [result()],
    count: 1,
    hasMore: false,
    mode: 'LEXICAL',
    degraded: true,
    sourceCounts: { TICKET: 1 },
    // PHASE P-INTENT: always present on the wire — `[]` when nothing was suggested.
    intents: [],
    ...overrides,
  };
}

/** One intent suggestion, as the server sends it (label/copy are SERVER-side by design). */
function intent(overrides: Partial<SearchIntentSuggestion> = {}): SearchIntentSuggestion {
  return {
    id: 'hr.leave.create',
    label: 'ثبت درخواست مرخصی',
    description: 'ثبت درخواست مرخصی برای خودتان و پیگیری وضعیت آن.',
    route: '/home/hr/leave',
    moduleId: 'hr',
    reason: '«مرخصی» با این قابلیت مطابقت دارد.',
    matchedTerms: ['مرخصی'],
    score: 0.82,
    confidence: 'HIGH',
    matchedBy: { lexical: true, semantic: false },
    ...overrides,
  };
}

/**
 * Types into the desktop field. Real timers: the debounce (250ms since PHASE SEARCH-14, which made
 * this field INCREMENTAL) is awaited via findBy*.
 */
async function type(text: string) {
  const user = userEvent.setup();
  await user.type(screen.getByTestId('global-search-input'), text);
  return user;
}

describe('CoreGlobalSearch', () => {
  beforeEach(() => {
    sessionMock.mockReturnValue(true);
    searchMock.mockResolvedValue(response());
  });

  afterEach(() => {
    jest.clearAllMocks();
    push.mockReset();
  });

  it('renders the search field with no request until something is typed', () => {
    render(<CoreGlobalSearch />);

    expect(screen.getByTestId('global-search-input')).toBeInTheDocument();
    expect(searchMock).not.toHaveBeenCalled();
  });

  it('debounces typing into a single request', async () => {
    render(<CoreGlobalSearch />);
    await type('ورود');

    // One request for the settled value, not one per keystroke.
    await waitFor(() => expect(searchMock).toHaveBeenCalledTimes(1), { timeout: 5000 });
    expect(searchMock).toHaveBeenLastCalledWith('ورود', expect.objectContaining({ limit: 8 }));
  });

  it('never sends a query shorter than the minimum', async () => {
    render(<CoreGlobalSearch />);
    await type('و');

    expect(
      await screen.findByText(/دست‌کم 2 نویسه/, undefined, { timeout: 5000 })
    ).toBeInTheDocument();
    expect(searchMock).not.toHaveBeenCalled();
  });

  it('skips the request entirely when there is no local session', async () => {
    sessionMock.mockReturnValue(false);

    render(<CoreGlobalSearch />);
    await type('ورود');

    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(searchMock).not.toHaveBeenCalled();
  });

  it('renders a result with its source label', async () => {
    render(<CoreGlobalSearch />);
    await type('ورود');

    const item = await screen.findByTestId('global-search-result', undefined, { timeout: 5000 });
    expect(item).toHaveAttribute('data-source', 'TICKET');
    expect(item).toHaveTextContent('TCK-1001 — خطا در ورود');
    expect(item).toHaveTextContent('تیکت‌ها');
  });

  it('renders an EXTERNAL result with its source-key label and opens the composed href (C9)', async () => {
    // The Commerce source (GAP-5): the badge comes from the source KEY, the href is the
    // platform-composed route to the existing Purchase Detail page — no new destination.
    searchMock.mockResolvedValue(
      response({
        results: [
          result({
            sourceType: 'EXTERNAL',
            sourceKey: 'commerce.purchase-document',
            sourceId: 'c9-doc',
            title: 'PR-1405-00001',
            snippet: 'PR-1405-00001',
            navigation: { href: '/home/commerce/purchases/c9-doc' },
          }),
        ],
        sourceCounts: { EXTERNAL: 1 },
      })
    );

    render(<CoreGlobalSearch />);
    await type('PR-1405');

    const item = await screen.findByTestId('global-search-result', undefined, { timeout: 5000 });
    expect(item).toHaveAttribute('data-source', 'EXTERNAL');
    expect(item).toHaveTextContent('سند درخواست خرید');
    // The facet row stays platform-only: no EXTERNAL chip is offered, because the server
    // would refuse `sourceType=EXTERNAL` as a filter.
    expect(screen.queryAllByTestId('global-search-facet')).toHaveLength(0);

    await userEvent.click(item);
    expect(push).toHaveBeenCalledWith('/home/commerce/purchases/c9-doc');
  });

  it('renders highlights as text nodes, never as markup', async () => {
    // A snippet carrying a script tag AND a highlight range over it. If any HTML path
    // existed, this would become an element; it must stay literal text.
    const hostile = '<img src=x onerror=alert(1)> ورود';
    // Offsets are DERIVED, not hardcoded: a literal index here would silently drift the
    // moment the fixture text changed, and the assertion below would then be testing
    // nothing.
    const start = hostile.indexOf('ورود');
    searchMock.mockResolvedValue(
      response({
        results: [
          result({ snippet: hostile, highlights: [{ start, end: start + 'ورود'.length }] }),
        ],
      })
    );

    const { container } = render(<CoreGlobalSearch />);
    await type('ورود');

    const item = await screen.findByTestId('global-search-result', undefined, { timeout: 5000 });
    // The tag is displayed verbatim…
    expect(item).toHaveTextContent('<img src=x onerror=alert(1)>');
    // …and no element was created from it.
    expect(container.querySelector('img')).toBeNull();

    // The highlighted range is wrapped in <mark>, with the matched text inside it.
    const marks = screen.getAllByTestId('search-highlight');
    expect(marks).toHaveLength(1);
    expect(marks[0]).toHaveTextContent('ورود');
  });

  it('clamps an out-of-range highlight instead of dropping snippet text', async () => {
    searchMock.mockResolvedValue(
      response({
        results: [result({ snippet: 'ورود', highlights: [{ start: 0, end: 999 }] })],
      })
    );

    render(<CoreGlobalSearch />);
    await type('ورود');

    const item = await screen.findByTestId('global-search-result', undefined, { timeout: 5000 });
    expect(item).toHaveTextContent('ورود');
  });

  it('shows the degraded banner WITHOUT naming a provider, model or credential', async () => {
    render(<CoreGlobalSearch />);
    await type('ورود');

    const banner = await screen.findByTestId('global-search-degraded', undefined, {
      timeout: 5000,
    });
    expect(banner).toHaveTextContent('نتایج ممکن است کامل نباشد.');
    // The reason is administrative information; the UI must not invent or echo one.
    for (const forbidden of ['OpenAI', 'openai', 'کلید', 'API', 'embedding', 'مدل']) {
      expect(banner.textContent).not.toContain(forbidden);
    }
  });

  it('hides the degraded banner when retrieval was not degraded', async () => {
    searchMock.mockResolvedValue(response({ degraded: false, mode: 'HYBRID' }));

    render(<CoreGlobalSearch />);
    await type('ورود');

    await screen.findByTestId('global-search-result', undefined, { timeout: 5000 });
    expect(screen.queryByTestId('global-search-degraded')).not.toBeInTheDocument();
  });

  it('navigates to the server-built href, appending the anchor when present', async () => {
    searchMock.mockResolvedValue(
      response({
        results: [
          result({
            sourceType: 'MESSAGE',
            sourceId: 'm1',
            navigation: { href: '/home/messages', anchor: 'c1' },
          }),
        ],
        sourceCounts: { MESSAGE: 1 },
      })
    );

    render(<CoreGlobalSearch />);
    const user = await type('ورود');

    await user.click(
      await screen.findByTestId('global-search-result', undefined, { timeout: 5000 })
    );

    expect(push).toHaveBeenCalledWith('/home/messages#c1');
  });

  /**
   * PHASE P-INTENT: suggestions in the panel.
   *
   * The properties asserted are the ones this component owns: a suggestion is RENDERED from
   * server-provided copy (so the catalogue stays the single source of labels), it NAVIGATES to the
   * server-built route and never posts anything, and its confidence is a WORD — never the numeric
   * score, which is not a probability.
   */
  it('renders a capability suggestion above the results and navigates to its route', async () => {
    searchMock.mockResolvedValue(
      response({ results: [result()], count: 1, sourceCounts: { TICKET: 1 }, intents: [intent()] })
    );

    render(<CoreGlobalSearch />);
    const user = await type('مرخصی');

    const suggestion = await screen.findByTestId(
      'global-search-intent',
      undefined,
      { timeout: 5000 }
    );

    // Server-side copy, rendered verbatim — no client-side translation of the catalogue.
    expect(suggestion).toHaveTextContent('ثبت درخواست مرخصی');
    expect(suggestion).toHaveTextContent('«مرخصی» با این قابلیت مطابقت دارد.');
    expect(suggestion).toHaveAttribute('data-intent', 'hr.leave.create');

    // The bucket, not the number.
    expect(suggestion).toHaveTextContent('مطابقت بالا');
    expect(suggestion).not.toHaveTextContent('82');

    await user.click(suggestion);
    expect(push).toHaveBeenCalledWith('/home/hr/leave');
  });

  it('does not claim "no results" when only a capability matched', async () => {
    searchMock.mockResolvedValue(response({ results: [], count: 0, sourceCounts: {}, intents: [intent()] }));

    render(<CoreGlobalSearch />);
    await type('مرخصی');

    await screen.findByTestId('global-search-intents', undefined, { timeout: 5000 });

    // The empty-result state would contradict the suggestion rendered above it.
    expect(screen.queryByText('نتیجهای یافت نشد.')).not.toBeInTheDocument();
  });

  it('renders no suggestion block when the server suggests nothing', async () => {
    searchMock.mockResolvedValue(response());

    render(<CoreGlobalSearch />);
    await type('ورود');

    await screen.findByTestId('global-search-result', undefined, { timeout: 5000 });
    expect(screen.queryByTestId('global-search-intents')).not.toBeInTheDocument();
  });

  it('navigates without a hash when the result carries no anchor', async () => {
    render(<CoreGlobalSearch />);
    const user = await type('ورود');

    await user.click(
      await screen.findByTestId('global-search-result', undefined, { timeout: 5000 })
    );

    expect(push).toHaveBeenCalledWith('/home/support/t1');
  });

  it('narrows by source when a facet chip is chosen', async () => {
    searchMock.mockResolvedValue(
      response({
        results: [result(), result({ sourceType: 'MESSAGE', sourceId: 'm1' })],
        count: 2,
        sourceCounts: { TICKET: 1, MESSAGE: 1 },
      })
    );

    render(<CoreGlobalSearch />);
    const user = await type('ورود');

    const chips = await screen.findAllByTestId('global-search-facet', undefined, { timeout: 5000 });
    const messageChip = chips.find((chip) => chip.getAttribute('data-source') === 'MESSAGE');
    expect(messageChip).toBeDefined();

    await user.click(messageChip as HTMLElement);

    await waitFor(() =>
      expect(searchMock).toHaveBeenLastCalledWith(
        'ورود',
        expect.objectContaining({ sourceType: 'MESSAGE' })
      )
    );
  });

  it('surfaces a failed search inside the panel and can retry', async () => {
    searchMock.mockRejectedValueOnce(new CoreApiError('جست‌وجو ناموفق بود.', 500));

    render(<CoreGlobalSearch />);
    const user = await type('ورود');

    expect(
      await screen.findByText('جست‌وجو ناموفق بود.', undefined, { timeout: 5000 })
    ).toBeInTheDocument();

    searchMock.mockResolvedValue(response());
    await user.click(screen.getByRole('button', { name: 'تلاش دوباره' }));

    expect(
      await screen.findByTestId('global-search-result', undefined, { timeout: 5000 })
    ).toBeInTheDocument();
  });

  it('reports an empty result set without inventing rows', async () => {
    searchMock.mockResolvedValue(
      response({ results: [], count: 0, sourceCounts: {}, degraded: false })
    );

    render(<CoreGlobalSearch />);
    await type('ورود');

    expect(
      await screen.findByText('نتیجه‌ای یافت نشد.', undefined, { timeout: 5000 })
    ).toBeInTheDocument();
    expect(screen.queryByTestId('global-search-result')).not.toBeInTheDocument();
  });

  it('says more results exist rather than linking to a page that does not exist', async () => {
    searchMock.mockResolvedValue(response({ hasMore: true }));

    render(<CoreGlobalSearch />);
    await type('ورود');

    expect(
      await screen.findByTestId('global-search-has-more', undefined, { timeout: 5000 })
    ).toBeInTheDocument();
    // No /home/search route exists in this phase, so there must be no link to one.
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });

  it('exposes the combobox wiring assistive technology needs', () => {
    render(<CoreGlobalSearch />);

    const input = screen.getByTestId('global-search-input');
    expect(input).toHaveAttribute('role', 'combobox');
    expect(input).toHaveAttribute('aria-controls', 'global-search-panel');
    expect(input).toHaveAttribute('aria-label', 'جست‌وجوی سراسری');
    expect(input).toHaveAttribute('aria-expanded', 'false');
  });

  it('closes the panel on Escape', async () => {
    render(<CoreGlobalSearch />);
    const user = await type('ورود');

    await screen.findByTestId('global-search-panel', undefined, { timeout: 5000 });
    await user.keyboard('{Escape}');

    await waitFor(() =>
      expect(screen.queryByTestId('global-search-panel')).not.toBeInTheDocument()
    );
  });

  it('opens the panel and focuses the field on Ctrl+Q from anywhere', async () => {
    render(<CoreGlobalSearch />);

    expect(screen.queryByTestId('global-search-panel')).not.toBeInTheDocument();

    fireEvent.keyDown(document, { key: 'q', code: 'KeyQ', ctrlKey: true });

    await screen.findByTestId('global-search-panel', undefined, { timeout: 5000 });
    await waitFor(() => expect(screen.getByTestId('global-search-input')).toHaveFocus());
  });

  it('still fires on a Persian layout, where the key reports ض instead of q', async () => {
    render(<CoreGlobalSearch />);

    // Same physical key, different layout: the shortcut must not depend on `key`.
    fireEvent.keyDown(document, { key: 'ض', code: 'KeyQ', ctrlKey: true });

    await screen.findByTestId('global-search-panel', undefined, { timeout: 5000 });
  });

  it('ignores Ctrl+Q with extra modifiers and other keys entirely', async () => {
    render(<CoreGlobalSearch />);

    fireEvent.keyDown(document, { key: 'q', code: 'KeyQ', ctrlKey: true, shiftKey: true });
    fireEvent.keyDown(document, { key: 'w', code: 'KeyW', ctrlKey: true });
    fireEvent.keyDown(document, { key: 'q', code: 'KeyQ' });

    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryByTestId('global-search-panel')).not.toBeInTheDocument();
  });

  /**
   * Device QA (Galaxy A55, 392px): the field's aria-label used to be rendered as a
   * tooltip the moment the field took focus, on top of the panel it had just opened.
   * `data-tip-hold` is how this component tells the tooltip provider to wait for a
   * press-and-hold instead — no bubble on tap, no bubble on focus.
   */
  it('declares a press-and-hold hint instead of an immediate label bubble', async () => {
    render(<CoreGlobalSearch />);

    expect(screen.getByTestId('global-search-input')).toHaveAttribute('data-tip-hold', '1200');
    expect(screen.getByTestId('global-search-trigger')).toHaveAttribute('data-tip-hold', '1200');

    // The mobile field lives inside the panel, so it exists only once that is open.
    fireEvent.keyDown(document, { key: 'q', code: 'KeyQ', ctrlKey: true });
    const mobile = await screen.findByTestId('global-search-input-mobile', undefined, {
      timeout: 5000,
    });
    expect(mobile).toHaveAttribute('data-tip-hold', '1200');
  });

  it('keeps the panel inside the viewport below `sm` instead of past the right edge', async () => {
    render(<CoreGlobalSearch />);
    fireEvent.keyDown(document, { key: 'q', code: 'KeyQ', ctrlKey: true });

    const panel = await screen.findByTestId('global-search-panel', undefined, { timeout: 5000 });

    // Mobile: a viewport-pinned sheet with gutters (the trigger there is a 40px icon).
    expect(panel.className).toContain('fixed');
    expect(panel.className).toContain('inset-x-3');
    // Desktop: still anchored under the inline field, but at its START edge — `end-0`
    // is `left: 0` under `dir="rtl"`, which is what pushed the panel off-screen.
    expect(panel.className).toContain('sm:start-0');
    expect(panel.className).not.toContain('end-0');
  });
});
