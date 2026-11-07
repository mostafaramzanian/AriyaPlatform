import { Logger } from '@nestjs/common';
import { MAX_INTENT_SUGGESTIONS } from './intent.constants';
import { INTENT_CATALOGUE } from './intent-catalogue';
import { IntentResolverService } from './intent-resolver.service';
import { IntentAvailabilityService } from './intent-availability.service';
import { prepareIntents, rankIntents } from './intent-matching';
import { buildVocabularyIndex } from './intent-vocabulary';
import type { IntentDefinition } from './intent.types';

/**
 * PHASE SEARCH-14: the resolver — the cap, the availability filter, and the wire shape.
 *
 * THE REAL CATALOGUE, unlike `intent-matching.spec.ts`. That is the point of this file: it asserts
 * what a caller actually receives for a query, against the entries the platform actually ships,
 * with availability stubbed so the test says nothing about RBAC.
 *
 * The property worth naming is that the cap is applied AFTER availability: the panel shows "the top
 * three you may open", not "the top three, minus any you may not". The fourth-ranked candidate is
 * therefore reachable, and the test below proves it by naming the fourth-ranked entry explicitly.
 */
describe('IntentResolverService', () => {
  // The degraded paths below log (that is the behaviour under test, not noise), so the logger is
  // silenced exactly as `search.service.spec.ts` silences it.
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  const prepared = prepareIntents(INTENT_CATALOGUE);
  const index = buildVocabularyIndex(
    INTENT_CATALOGUE.map((entry) => ({
      id: entry.id,
      terms: entry.terms,
      spans: [...entry.utterances, ...(entry.collocations ?? [])],
    }))
  );

  /** The order the matcher itself produces, so the resolver's filtering can be stated relative to it. */
  const rankedIds = (query: string): string[] =>
    rankIntents(query, prepared, index).map((match) => match.definition.id);

  const build = (available: (definition: IntentDefinition) => boolean | Promise<boolean>) => {
    const availability = {
      isAvailable: jest.fn(async (definition: IntentDefinition) => available(definition)),
    };

    return {
      service: new IntentResolverService(availability as unknown as IntentAvailabilityService),
      availability,
    };
  };

  it('shows the best AVAILABLE suggestions, capped, in rank order', async () => {
    const { service } = build(() => true);
    const query = 'مرخصی نامه اعلان نظرسنجی';

    const suggestions = await service.resolve({
      userId: 'user-1',
      normalizedQuery: query,
      queryEmbedding: null,
    });

    expect(suggestions).toHaveLength(MAX_INTENT_SUGGESTIONS);
    expect(suggestions.map((suggestion) => suggestion.id)).toEqual(
      rankedIds(query).slice(0, MAX_INTENT_SUGGESTIONS)
    );
  });

  it('fills a withheld slot from further down the ranking', async () => {
    const query = 'مرخصی نامه اعلان نظرسنجی';
    const order = rankedIds(query);
    const withheld = order[0];

    const { service, availability } = build((definition) => definition.id !== withheld);

    const suggestions = await service.resolve({
      userId: 'user-1',
      normalizedQuery: query,
      queryEmbedding: null,
    });

    expect(suggestions.map((suggestion) => suggestion.id)).not.toContain(withheld);
    // A FULL panel, not a short one: the fourth-ranked entry took the withheld slot, which is what
    // makes the cap a cap on SHOWN suggestions rather than on candidates examined.
    expect(suggestions).toHaveLength(MAX_INTENT_SUGGESTIONS);
    expect(suggestions.map((suggestion) => suggestion.id)).toEqual(
      order.filter((id) => id !== withheld).slice(0, MAX_INTENT_SUGGESTIONS)
    );
    // Availability is asked only about candidates it examines, never about the whole catalogue.
    expect(availability.isAvailable.mock.calls.length).toBeLessThanOrEqual(
      MAX_INTENT_SUGGESTIONS + 1
    );
  });

  it('suggests nothing for a query that resembles no capability', async () => {
    const { service } = build(() => true);

    const suggestions = await service.resolve({
      userId: 'user-1',
      normalizedQuery: 'qqzzxxnomatch',
      queryEmbedding: null,
    });

    expect(suggestions).toEqual([]);
  });

  it('serves no suggestions — and never throws — when availability itself fails', async () => {
    const { service } = build(() => Promise.reject(new Error('rbac unavailable')));

    await expect(
      service.resolve({ userId: 'user-1', normalizedQuery: 'مرخصی', queryEmbedding: null })
    ).resolves.toEqual([]);
  });

  it('refuses to resolve without an actor', async () => {
    const { service, availability } = build(() => true);

    await expect(
      service.resolve({ userId: '', normalizedQuery: 'مرخصی', queryEmbedding: null })
    ).resolves.toEqual([]);
    expect(availability.isAvailable).not.toHaveBeenCalled();
  });

  describe('the wire shape', () => {
    it('reports a vocabulary match with its matched terms and a Persian reason', async () => {
      const { service } = build(() => true);

      const [suggestion] = await service.resolve({
        userId: 'user-1',
        normalizedQuery: 'مرخصی',
        queryEmbedding: null,
      });

      expect(suggestion.id).toBe('hr.leave.create');
      expect(suggestion.route).toBe('/admin/hr/leave');
      expect(suggestion.moduleId).toBe('hr');
      expect(suggestion.confidence).toBe('HIGH');
      expect(suggestion.matchedTerms).toEqual(['مرخصی']);
      expect(suggestion.reason).toContain('واژههای منطبق');
      // THE SEMANTIC ARM DOES NOT EXIST in this release, and the response says so rather than
      // claiming evidence it never gathered.
      expect(suggestion.matchedBy).toEqual({ lexical: true, semantic: false });
    });

    it('OMITS moduleId for a destination that is not module-gated', async () => {
      const { service } = build(() => true);

      const [suggestion] = await service.resolve({
        userId: 'user-1',
        normalizedQuery: 'پیام',
        queryEmbedding: null,
      });

      expect(suggestion.id).toBe('core.messages');
      // Omitted, not `undefined`: a client that truth-tests the field must not mistake a personal
      // surface for a module-scoped one.
      expect(Object.prototype.hasOwnProperty.call(suggestion, 'moduleId')).toBe(false);
    });

    it('uses the curated reason for a prefix match, and names no term', async () => {
      const { service } = build(() => true);

      const [suggestion] = await service.resolve({
        userId: 'user-1',
        normalizedQuery: 'مر',
        queryEmbedding: null,
      });

      expect(suggestion.id).toBe('hr.leave.create');
      expect(suggestion.confidence).toBe('MEDIUM');
      expect(suggestion.matchedTerms).toEqual([]);
      // The curated line, not a term list: nothing specific was matched, and inventing a term list
      // would put words on screen that never appeared in the query.
      expect(suggestion.reason).toBe(
        INTENT_CATALOGUE.find((entry) => entry.id === 'hr.leave.create')?.reason
      );
    });
  });
});
