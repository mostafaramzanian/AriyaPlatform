/**
 * PHASE P-INTENT (committed in PHASE SEARCH-14): the resolver.
 *
 * The thin, stateful shell around the pure matcher. It owns exactly three responsibilities, and
 * nothing else:
 *
 *   1. PREPARE ONCE. `prepareIntents` and `buildVocabularyIndex` run in the constructor over the
 *      immutable catalogue, so a query costs no normalization and no frequency counting — the work
 *      that cannot change between requests is done once, at startup.
 *   2. FILTER BY AVAILABILITY, LAZILY AND IN ORDER. Candidates arrive sorted, and the stage asks
 *      about availability only until `MAX_INTENT_SUGGESTIONS` have been ACCEPTED. A withheld
 *      suggestion is skipped and the next candidate is tried, which is what makes the cap a cap on
 *      SHOWN suggestions rather than a cap on candidates examined: "the top three you may actually
 *      open" is the useful answer, and "the top three, minus any you may not" is not.
 *   3. PRESENT. Field-by-field assembly of the DTO, so no catalogue object is ever spread into a
 *      response — the same rule `SearchService` applies to results.
 *
 * IT NEVER THROWS. Intent discovery is an ADDITION to retrieval, presented in the same panel, so a
 * failure here must cost the suggestions and not the search — exactly the way the semantic and
 * exact-identifier arms degrade. The `catch` is at this boundary because this is the boundary that
 * talks to RBAC and the entitlement registry.
 *
 * NOTHING HERE READS A QUERY PARAMETER, A HEADER OR A BODY. `userId` arrives from
 * `SearchService.scope`, which resolved it from the authenticated request, so one caller cannot
 * discover what another is offered.
 */

import { Injectable, Logger } from '@nestjs/common';
import { MAX_INTENT_SUGGESTIONS } from './intent.constants';
import { INTENT_CATALOGUE } from './intent-catalogue';
import { IntentAvailabilityService } from './intent-availability.service';
import {
  prepareIntents,
  rankIntents,
  type IntentMatch,
  type PreparedIntent,
} from './intent-matching';
import { buildVocabularyIndex, type VocabularyIndex } from './intent-vocabulary';
import type {
  IntentResolverContract,
  IntentResolutionInput,
  IntentSuggestionDto,
} from './intent.types';

@Injectable()
export class IntentResolverService implements IntentResolverContract {
  private readonly logger = new Logger(IntentResolverService.name);
  private readonly prepared: readonly PreparedIntent[];
  private readonly index: VocabularyIndex;

  constructor(private readonly availability: IntentAvailabilityService) {
    this.prepared = prepareIntents(INTENT_CATALOGUE);
    this.index = buildVocabularyIndex(
      INTENT_CATALOGUE.map((definition) => ({
        id: definition.id,
        terms: definition.terms,
        // Utterances AND collocations are span evidence — the same separation the matcher makes.
        spans: [...definition.utterances, ...(definition.collocations ?? [])],
      }))
    );
  }

  async resolve(input: IntentResolutionInput): Promise<IntentSuggestionDto[]> {
    const { userId, normalizedQuery } = input;

    if (!userId || !normalizedQuery) return [];

    try {
      const ranked = rankIntents(normalizedQuery, this.prepared, this.index);
      const suggestions: IntentSuggestionDto[] = [];

      for (const match of ranked) {
        if (suggestions.length >= MAX_INTENT_SUGGESTIONS) break;
        if (!(await this.availability.isAvailable(match.definition, userId))) continue;
        suggestions.push(this.present(match));
      }

      return suggestions;
    } catch (error) {
      // Count and cause only, never the query text: a suggestion attempt is not worth logging what
      // the caller typed.
      this.logger.warn(
        `Intent resolution failed - serving no suggestions: ${
          error instanceof Error ? error.message : 'unknown error'
        }`
      );
      return [];
    }
  }

  /**
   * Assembles the wire DTO FIELD BY FIELD.
   *
   * `matchedBy.semantic` is always `false` in this release: the semantic arm needs an
   * utterance-embedding index that does not exist (`intent-matching.ts` says why), and reporting
   * `true` without one would be a false statement in the response. `lexical` is `true` for every
   * suggestion this resolver can produce, because both of its arms are lexical.
   */
  private present(match: IntentMatch): IntentSuggestionDto {
    const { definition } = match;
    const matchedTerms = [...match.matchedTerms];

    return {
      id: definition.id,
      label: definition.label,
      description: definition.description,
      route: definition.route,
      // Omitted rather than `undefined`, so a personal surface cannot be mistaken for a
      // module-scoped one by a client that truth-tests the field.
      ...(definition.moduleId === undefined ? {} : { moduleId: definition.moduleId }),
      reason: this.reason(match),
      matchedTerms,
      score: match.score,
      confidence: match.confidence,
      matchedBy: { lexical: true, semantic: false },
    };
  }

  /**
   * The Persian line explaining WHY this suggestion is here.
   *
   * TWO CASES, and the split is the contract's own: a vocabulary match names the terms that
   * matched (they are the user's words, from the user's own normalized text and the catalogue,
   * never from a restricted record), while a match with nothing specific in it uses the entry's
   * curated `reason`. A vocabulary match that came from a SPAN alone has no single term to name,
   * which is why the curated line is also the fallback there — inventing a term list for it would
   * put words on screen that never matched.
   */
  private reason(match: IntentMatch): string {
    if (match.evidence === 'vocabulary' && match.matchedTerms.length > 0) {
      return `واژههای منطبق: ${match.matchedTerms.map((term) => `«${term}»`).join('، ')}`;
    }

    return match.definition.reason;
  }
}
