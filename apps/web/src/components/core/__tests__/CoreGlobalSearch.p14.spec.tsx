import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { CoreGlobalSearch } from '../CoreGlobalSearch';
import { hasLocalSession } from '@/lib/core-http';
import {
  globalSearch,
  type IntentSuggestion,
  type SearchResponse,
  type SearchResult,
} from '@/lib/search-api';

/**
 * PHASE SEARCH-14: the INCREMENTAL panel — grouping, dedupe, staleness, and suggestions.
 *
 * `CoreGlobalSearch.spec.tsx` (49J) keeps owning retrieval rendering, highlight-to-text-nodes and the
 * degraded banner. THIS file owns what the phase changed, and it is a separate file for the same
 * reason `CorrSearchView.p13.spec.tsx` is: a reader diffing the two should see the OLD behaviour
 * untouched rather than one file that says two things.
 *
 * Three properties here are defects if they regress:
 *
 *   1. GROUPING — «مر» reaches more than one source, so the panel says which source each card came
 *      from instead of producing one undifferentiated run.
 *   2. STALENESS — a slow response for an OLDER query must never replace a newer one. The component
 *      already cancelled stale effects (49J); this pins it, because prefix search makes overlapping
 *      requests the NORMAL case rather than an edge one.
 *   3. SUGGESTIONS ARE NAVIGATION — pressing one pushes a SERVER-BUILT route and nothing else.
 */

const push = jest.fn();

jest.mock('next/navigation', () => ({
  useRouter: () => ({ push, replace: jest.fn() }),
  usePathname: () => '/admin',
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
    navigation: { href: '/admin/support/t1' },
    ...overrides,
  };
}

function intent(overrides: Partial<IntentSuggestion> = {}): IntentSuggestion {
  return {
    id: 'hr.leave.create',
    label: 'ثبت درخواست مرخصی',
    description: 'ثبت مرخصی استحقاقی یا استعلاجی',
    route: '/admin/hr/leave',
    moduleId: 'hr',
    reason: 'واژه‌های منطبق: «مرخصی»',
    matchedTerms: ['مرخصی'],
    score: 1,
    confidence: 'HIGH',
    matchedBy: { lexical: true, semantic: false },
    ...overrides,
  };
}

function response(overrides: Partial<SearchResponse> = {}): SearchResponse {
  return {
    query: 'مر',
    normalizedQuery: 'مر',
    results: [result()],
    count: 1,
    hasMore: false,
    mode: 'LEXICAL',
    degraded: false,
    sourceCounts: { TICKET: 1 },
    intents: [],
    ...overrides,
  };
}

/** A promise the test settles by hand, so response ORDER can be inverted deliberately. */
function deferred() {
  let resolve!: (value: SearchResponse) => void;
  const promise = new Promise<SearchResponse>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

async function type(text: string) {
  const user = userEvent.setup();
  await user.type(screen.getByTestId('global-search-input'), text);
  return user;
}

describe('CoreGlobalSearch — the incremental panel (SEARCH-14)', () => {
  beforeEach(() => {
    sessionMock.mockReturnValue(true);
    searchMock.mockResolvedValue(response());
  });

  afterEach(() => {
    jest.clearAllMocks();
    push.mockReset();
  });

  it('sends a two-character query, which is the case the expansion exists for', async () => {
    render(<CoreGlobalSearch />);
    await type('مر');

    await waitFor(() => expect(searchMock).toHaveBeenCalledTimes(1), { timeout: 5000 });
    expect(searchMock).toHaveBeenLastCalledWith('مر', expect.objectContaining({ limit: 8 }));
  });

  it('groups results by source, in the facet chip order, with EXTERNAL last', async () => {
    searchMock.mockResolvedValue(
      response({
        results: [
          result({ sourceType: 'TICKET', sourceId: 't1', title: 'تیکت' }),
          result({
            sourceType: 'EXTERNAL',
            sourceKey: 'hr.leave-request',
            sourceId: 'l1',
            title: 'مرخصی',
          }),
          result({ sourceType: 'TICKET', sourceId: 't2', title: 'تیکت دوم' }),
        ],
        sourceCounts: { TICKET: 2, EXTERNAL: 1 },
      })
    );

    render(<CoreGlobalSearch />);
    await type('مرخصی');

    const groups = await screen.findAllByTestId('global-search-group', undefined, {
      timeout: 5000,
    });

    expect(groups.map((group) => group.getAttribute('data-source'))).toEqual([
      'TICKET',
      'EXTERNAL',
    ]);
    // The external bucket uses the SAME fallback word the per-result badge uses — one word for one
    // bucket, not a second invented term for it.
    expect(groups[1]).toHaveTextContent('سایر');
  });

  it('renders a duplicated card ONCE', async () => {
    const duplicate = result({
      sourceType: 'EXTERNAL',
      sourceKey: 'hr.leave-request',
      sourceId: 'l1',
    });
    searchMock.mockResolvedValue(response({ results: [duplicate, { ...duplicate }] }));

    render(<CoreGlobalSearch />);
    await type('مرخصی');

    await screen.findByTestId('global-search-result', undefined, { timeout: 5000 });
    expect(screen.getAllByTestId('global-search-result')).toHaveLength(1);
  });

  it('keeps two EXTERNAL rows from different sources apart', async () => {
    // The identity includes the source KEY: two bounded contexts may legitimately use the same id,
    // and collapsing them would hide one source's row behind the other's.
    searchMock.mockResolvedValue(
      response({
        results: [
          result({ sourceType: 'EXTERNAL', sourceKey: 'a.source', sourceId: 'x', title: 'A' }),
          result({ sourceType: 'EXTERNAL', sourceKey: 'b.source', sourceId: 'x', title: 'B' }),
        ],
      })
    );

    render(<CoreGlobalSearch />);
    await type('مرخصی');

    // `findByTestId` refuses to resolve when MORE than one match exists, so the count is asserted
    // through `waitFor` — the two cards are the whole point of this test.
    await waitFor(() => expect(screen.getAllByTestId('global-search-result')).toHaveLength(2), {
      timeout: 4000,
    });
  });

  it('never lets a stale response replace a newer one', async () => {
    const older = deferred();
    const newer = deferred();
    searchMock.mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise);

    render(<CoreGlobalSearch />);
    await type('مر');
    await waitFor(() => expect(searchMock).toHaveBeenCalledTimes(1), { timeout: 5000 });

    await type('خص');
    await waitFor(() => expect(searchMock).toHaveBeenCalledTimes(2), { timeout: 5000 });

    // The NEWER query answers first, then the older one arrives late.
    newer.resolve(response({ results: [result({ title: 'تازه' })] }));
    await screen.findByText('تازه', undefined, { timeout: 5000 });

    older.resolve(response({ results: [result({ title: 'کهنه' })] }));
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(screen.queryByText('کهنه')).toBeNull();
    expect(screen.getByText('تازه')).toBeInTheDocument();
  });

  it('shows suggestions even when no stored row matched', async () => {
    // The distinguishing case: "no row looks like this" and "no capability applies" are different
    // facts, and the panel used to answer both with the same empty list.
    searchMock.mockResolvedValue(
      response({ results: [], count: 0, sourceCounts: {}, intents: [intent()] })
    );

    render(<CoreGlobalSearch />);
    await type('مرخصی');

    const section = await screen.findByTestId('global-search-intents', undefined, {
      timeout: 5000,
    });
    expect(section).toBeInTheDocument();
    expect(screen.getByTestId('global-search-intent')).toHaveTextContent('ثبت درخواست مرخصی');
  });

  it('navigates to the SERVER-BUILT route and applies no gate of its own', async () => {
    searchMock.mockResolvedValue(response({ results: [], intents: [intent()] }));

    render(<CoreGlobalSearch />);
    const user = await type('مرخصی');

    await user.click(
      await screen.findByTestId('global-search-intent', undefined, { timeout: 5000 })
    );

    expect(push).toHaveBeenCalledWith('/admin/hr/leave');
  });

  it('marks a prefix-only suggestion as possibly relevant, without a number', async () => {
    searchMock.mockResolvedValue(
      response({ results: [], intents: [intent({ confidence: 'MEDIUM', matchedTerms: [] })] })
    );

    render(<CoreGlobalSearch />);
    await type('مر');

    const button = await screen.findByTestId('global-search-intent', undefined, { timeout: 5000 });
    expect(button).toHaveTextContent('ممکن است مرتبط باشد');
    // No percentage is shown anywhere: the score orders suggestions, it is not a probability.
    expect(button.textContent).not.toMatch(/\d+\s?[٪%]/);
  });

  it('renders no suggestion section when the server suggests nothing', async () => {
    searchMock.mockResolvedValue(response({ intents: [] }));

    render(<CoreGlobalSearch />);
    await type('مرخصی');

    await screen.findByTestId('global-search-result', undefined, { timeout: 5000 });
    expect(screen.queryByTestId('global-search-intents')).toBeNull();
  });
});
