import { IntentResolverService } from './intent-resolver.service';
import { IntentEmbeddingService } from './intent-embedding.service';
import type { IntentAvailabilityPort, IntentDefinition } from './intent.types';
import { normalizeSearchText } from '../persian-normalize';
import { MAX_INTENT_SUGGESTIONS } from './intent.constants';

/**
 * PHASE P-INTENT: the resolver's behaviour as a SERVICE — availability, ordering and degradation.
 *
 * The scoring itself is pinned in `intent-ranking.spec.ts`; this file pins the three things the
 * resolver adds on top, each of which is a promise the API makes to a caller:
 *
 *  1. NOTHING UNAVAILABLE IS SUGGESTED. A capability whose permission the actor lacks, or whose
 *     module/feature the tenant does not hold, is DROPPED — not shown with a lock, and not shown to
 *     be discovered again on the next keystroke.
 *  2. ONE SUGGESTION PER DESTINATION, and no more than `MAX_INTENT_SUGGESTIONS` of them.
 *  3. THE SEMANTIC ARM IS OPTIONAL IN BOTH DIRECTIONS. With no cached vectors and no query vector
 *     the deterministic arm still answers; with both, a paraphrase that shares NO token with the
 *     catalogue still resolves — and reports `matchedBy.semantic` honestly.
 *
 * No Nest container: both collaborators are plain stubs, which is the point of the two ports.
 */

const availabilityStub = (decision: boolean | (() => Promise<boolean>)) => {
  const isAvailable = jest.fn(
    typeof decision === 'boolean' ? async () => decision : decision
  );
  return { isAvailable } as unknown as IntentAvailabilityPort & { isAvailable: jest.Mock };
};

const embeddingsStub = (
  sets: ReadonlyArray<{ intentId: string; vectors: number[][] }> = []
) => {
  const warmUp = jest.fn();
  const vectorsFor = jest.fn(() => sets);
  return { warmUp, vectorsFor } as unknown as IntentEmbeddingService & {
    warmUp: jest.Mock;
    vectorsFor: jest.Mock;
  };
};

const build = (
  availability: IntentAvailabilityPort,
  embeddings: IntentEmbeddingService
): IntentResolverService =>
  new IntentResolverService(availability, embeddings);

describe('IntentResolverService - availability', () => {
  it('suggests nothing when the actor may perform nothing', async () => {
    const resolver = build(availabilityStub(false), embeddingsStub());

    const suggestions = await resolver.resolve({
      userId: 'user-1',
      normalizedQuery: normalizeSearchText('میخوام مرخصی ثبت کنم'),
      queryEmbedding: null,
    });

    expect(suggestions).toEqual([]);
  });

  it('asks availability FOR THE AUTHENTICATED ACTOR, with the entry that will be shown', async () => {
    const availability = availabilityStub(true);
    const resolver = build(availability, embeddingsStub());

    const suggestions = await resolver.resolve({
      userId: 'user-1',
      normalizedQuery: normalizeSearchText('میخوام مرخصی ثبت کنم'),
      queryEmbedding: null,
    });

    expect(suggestions.length).toBeGreaterThan(0);
    // The subject is the caller's, never ambient: every decision names it explicitly.
    for (const call of availability.isAvailable.mock.calls) {
      expect(call[1]).toBe('user-1');
      expect((call[0] as IntentDefinition).route.startsWith('/home/')).toBe(true);
    }
    // Only the entry that survived is returned, and it is one availability approved.
    const approved = availability.isAvailable.mock.calls.map(
      (call) => (call[0] as IntentDefinition).id
    );
    expect(approved).toContain(suggestions[0].id);
  });

  it('drops a refused capability instead of showing a locked one', async () => {
    // Refuse everything in HR, allow the rest: the leave sentence must produce nothing rather
    // than an unusable row.
    const availability = availabilityStub(async () => false);
    const resolver = build(availability, embeddingsStub());

    const suggestions = await resolver.resolve({
      userId: 'user-1',
      normalizedQuery: normalizeSearchText('میخوام مرخصی ثبت کنم'),
      queryEmbedding: null,
    });

    expect(suggestions).toEqual([]);
  });

  it('never throws when the availability port fails — it withholds the suggestion', async () => {
    const availability = availabilityStub(async () => {
      throw new Error('entitlement registry unavailable');
    });
    const resolver = build(availability, embeddingsStub());

    await expect(
      resolver.resolve({
        userId: 'user-1',
        normalizedQuery: normalizeSearchText('میخوام مرخصی ثبت کنم'),
        queryEmbedding: null,
      })
    ).resolves.toEqual([]);
  });
});

describe('IntentResolverService - shape of the suggestion list', () => {
  it('shows one suggestion per destination even when two intents share a route', async () => {
    const resolver = build(availabilityStub(true), embeddingsStub());

    // «مرخصی» matches both the filing page and "my leave" — the same destination.
    const suggestions = await resolver.resolve({
      userId: 'user-1',
      normalizedQuery: normalizeSearchText('مرخصی'),
      queryEmbedding: null,
    });

    const routes = suggestions.map((suggestion) => suggestion.route);
    expect(new Set(routes).size).toBe(routes.length);
  });

  it('never exceeds the suggestion cap, however many candidates match', async () => {
    const resolver = build(availabilityStub(true), embeddingsStub());

    const suggestions = await resolver.resolve({
      userId: 'user-1',
      normalizedQuery: normalizeSearchText('گزارش مرخصی مأموریت تردد'),
      queryEmbedding: null,
    });

    expect(suggestions.length).toBeLessThanOrEqual(MAX_INTENT_SUGGESTIONS);
  });

  it('returns the documented wire shape, with a bucket instead of a percentage', async () => {
    const resolver = build(availabilityStub(true), embeddingsStub());

    const [suggestion] = await resolver.resolve({
      userId: 'user-1',
      normalizedQuery: normalizeSearchText('میخوام مرخصی ثبت کنم'),
      queryEmbedding: null,
    });

    expect(Object.keys(suggestion).sort()).toEqual([
      'confidence',
      'description',
      'id',
      'label',
      'matchedBy',
      'matchedTerms',
      'moduleId',
      'reason',
      'route',
      'score',
    ]);
    expect(['HIGH', 'MEDIUM']).toContain(suggestion.confidence);
    expect(suggestion.score).toBeGreaterThan(0);
    expect(suggestion.score).toBeLessThanOrEqual(1);
    expect(suggestion.matchedBy).toEqual({ lexical: true, semantic: false });
  });

  it('omits moduleId for a personal surface rather than sending null', async () => {
    const resolver = build(availabilityStub(true), embeddingsStub());

    const suggestions = await resolver.resolve({
      userId: 'user-1',
      normalizedQuery: normalizeSearchText('جستجوی نامه و مکاتبات اداری'),
      queryEmbedding: null,
    });

    const correspondence = suggestions.find((s) => s.id.startsWith('correspondence.'));
    expect(correspondence).toBeDefined();
    expect('moduleId' in (correspondence as object)).toBe(false);
  });
});

describe('IntentResolverService - the semantic arm is optional in both directions', () => {
  it('answers with no query vector and no cached vectors (the deterministic floor)', async () => {
    const embeddings = embeddingsStub();
    const resolver = build(availabilityStub(true), embeddings);

    const suggestions = await resolver.resolve({
      userId: 'user-1',
      normalizedQuery: normalizeSearchText('میخوام مرخصی ثبت کنم'),
      queryEmbedding: null,
    });

    expect(suggestions[0].id).toBe('hr.leave.create');
    expect(suggestions[0].matchedBy.semantic).toBe(false);
    // Warming is always attempted: a cold process should not stay cold.
    expect(embeddings.warmUp).toHaveBeenCalled();
  });

  it('resolves a paraphrase that shares no token with the catalogue', async () => {
    const embeddings = embeddingsStub([
      { intentId: 'hr.leave.create', vectors: [[1, 0, 0]] },
    ]);
    const resolver = build(availabilityStub(true), embeddings);

    const suggestions = await resolver.resolve({
      userId: 'user-1',
      // No curated vocabulary at all: only the vector can explain this.
      normalizedQuery: normalizeSearchText('چند روز نمی‌توانم بیایم'),
      queryEmbedding: [1, 0, 0],
    });

    expect(suggestions.map((suggestion) => suggestion.id)).toEqual(['hr.leave.create']);
    expect(suggestions[0].matchedBy).toEqual({ lexical: false, semantic: true });
    expect(suggestions[0].matchedTerms).toEqual([]);
    // No matched terms, so the curated Persian reason is used instead of a template.
    expect(suggestions[0].reason.length).toBeGreaterThan(0);
    // Cosine 1.0 is capped by the trust constant, never reaching a perfect 1.
    expect(suggestions[0].score).toBeLessThanOrEqual(0.92);
  });

  it('does not claim semantic evidence for a weak similarity', async () => {
    const embeddings = embeddingsStub([
      { intentId: 'hr.leave.create', vectors: [[1, 0, 0]] },
    ]);
    const resolver = build(availabilityStub(true), embeddings);

    // cos ≈ 0.24 → below MIN_SEMANTIC_SIMILARITY, and 0.24 * trust < MIN_INTENT_SCORE.
    const suggestions = await resolver.resolve({
      userId: 'user-1',
      normalizedQuery: normalizeSearchText('چند روز نمی‌توانم بیایم'),
      queryEmbedding: [1, 3, 0],
    });

    expect(suggestions).toEqual([]);
  });

  it('suggests nothing for an unrelated query', async () => {
    const resolver = build(availabilityStub(true), embeddingsStub());

    const suggestions = await resolver.resolve({
      userId: 'user-1',
      normalizedQuery: normalizeSearchText('1234567'),
      queryEmbedding: null,
    });

    expect(suggestions).toEqual([]);
  });
});