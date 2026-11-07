import { Inject, Injectable, Logger } from '@nestjs/common';
import { INTENT_CATALOGUE } from './intent-catalogue';
import {
  MAX_INTENT_CANDIDATES,
  MAX_INTENT_SUGGESTIONS,
  MIN_INTENT_QUERY_LENGTH,
  INTENT_AVAILABILITY_PORT,
} from './intent.constants';
import { IntentEmbeddingService } from './intent-embedding.service';
import {
  admitIntent,
  applyPhraseBonus,
  buildIntentMatchProfile,
  buildIntentTokenIndex,
  cosineSimilarity,
  intentConfidence,
  intentEvidence,
  intentQueryTokens,
  scoreIntent,
  scoreIntentLexically,
  withinSuggestionBand,
  type IntentMatchProfile,
  type IntentTokenIndex,
} from './intent-ranking';
import type {
  IntentAvailabilityPort,
  IntentDefinition,
  IntentResolutionInput,
  IntentResolverContract,
  IntentSuggestionDto,
} from './intent.types';

/** One scored candidate, before admission and before availability is asked. */
interface ScoredIntent {
  readonly definition: IntentDefinition;
  readonly lexicalEvidence: number;
  readonly score: number;
  readonly matched: readonly string[];
  readonly evidence: { lexical: boolean; semantic: boolean };
  /** The best cosine similarity against the entry's anchors, or `null` when the arm could not run. */
  readonly semantic: number | null;
}

/**
 * PHASE P-INTENT: the resolver — scoring, ordering, and the bounded availability stage.
 *
 * THE PIPELINE, AND WHY EACH STEP IS WHERE IT IS
 * ----------------------------------------------
 *  1. NORMALIZE-AGAIN? No. The caller passes the ALREADY-NORMALIZED query, so the vocabulary and
 *     the query went through the same `persian-normalize.ts` function. Re-normalizing would be
 *     harmless today and a second definition of "same word" the first time it diverged.
 *  2. SCORE EVERYTHING. Scoring is pure CPU over an in-memory catalogue, so there is no reason to
 *     bound it — bounding here would mean choosing which capabilities are worth *considering*.
 *  3. DROP, DON'T RANK LOW. A candidate below `MIN_INTENT_SCORE`, or one whose evidence does not
 *     clear `MIN_INTENT_EVIDENCE_IDF` and carries no semantic support, is absent — not last. The
 *     panel shows a suggestion list only when something actually explains the query.
 *  4. ONE PER DESTINATION. Two intents can share a route (filing leave and reviewing your own
 *     leave both land on `/home/hr/leave`); listing the page twice is noise, so the higher-scoring
 *     entry keeps it.
 *  5. TRUNCATE TO `MAX_INTENT_CANDIDATES`, THEN ASK THE PLATFORM. Availability is real I/O, so it
 *     runs on a bounded prefix — the same "authorize a bounded set, after ranking" shape the search
 *     pipeline uses. Refusals are DROPPED rather than surfaced: an intent the actor cannot perform
 *     is not a suggestion with a lock on it.
 *  6. TRUNCATE TO `MAX_INTENT_SUGGESTIONS`. §5: a short list, not a menu.
 *
 * THE CATALOGUE IS SCORED AGAINST ITS OWN IDF INDEX, built once at construction from the catalogue
 * itself. Nothing about scoring depends on the corpus, the tenant or the process, which is what
 * makes the acceptance phrases pinnable in a unit test with no database.
 */
@Injectable()
export class IntentResolverService implements IntentResolverContract {
  private readonly logger = new Logger(IntentResolverService.name);

  private readonly profiles: ReadonlyMap<string, IntentMatchProfile>;
  private readonly index: IntentTokenIndex;

  constructor(
    @Inject(INTENT_AVAILABILITY_PORT) private readonly availability: IntentAvailabilityPort,
    private readonly embeddings: IntentEmbeddingService
  ) {
    const profiles = INTENT_CATALOGUE.map((definition) => buildIntentMatchProfile(definition));
    this.profiles = new Map(profiles.map((profile) => [profile.intentId, profile]));
    this.index = buildIntentTokenIndex(profiles);
  }

  async resolve(input: IntentResolutionInput): Promise<IntentSuggestionDto[]> {
    const query = input.normalizedQuery;

    if (query.length < MIN_INTENT_QUERY_LENGTH) return [];

    // Fire-and-forget: the first searches after a cold start run the deterministic arm only.
    this.embeddings.warmUp(INTENT_CATALOGUE);

    const tokens = intentQueryTokens(query);
    if (tokens.length === 0) return [];

    // Read AFTER warmUp so a pass that has just completed is usable immediately.
    const vectors = new Map<string, readonly (readonly number[])[]>();
    for (const set of this.embeddings.vectorsFor(INTENT_CATALOGUE)) {
      vectors.set(set.intentId, set.vectors);
    }

    const scored = INTENT_CATALOGUE.map((definition) =>
      this.scoreOne(definition, query, tokens, input.queryEmbedding, vectors)
    ).filter((candidate): candidate is ScoredIntent => candidate !== null);

    // ADMISSION IS COMPETITIVE, so it needs the field before it can judge a member of it: a
    // candidate that is only justified by a single subject term is admitted when nothing else
    // explains the sentence better (see `admitIntent`). With no candidates there is no top score and
    // nothing to admit.
    const topScore = scored.reduce((best, candidate) => Math.max(best, candidate.score), 0);

    const admitted = scored
      .filter((candidate) =>
        admitIntent(candidate.score, candidate.lexicalEvidence, candidate.semantic, topScore)
      )
      .filter((candidate) => withinSuggestionBand(candidate.score, topScore))
      .sort(
        (a, b) =>
          b.score - a.score ||
          b.definition.priority - a.definition.priority ||
          a.definition.id.localeCompare(b.definition.id)
      );

    // One suggestion per destination, highest score first.
    const seenRoutes = new Set<string>();
    const distinct = admitted.filter((candidate) => {
      if (seenRoutes.has(candidate.definition.route)) return false;
      seenRoutes.add(candidate.definition.route);
      return true;
    });

    const candidates = distinct.slice(0, MAX_INTENT_CANDIDATES);

    const available = await Promise.all(
      candidates.map(async (candidate) => {
        try {
          const ok = await this.availability.isAvailable(candidate.definition, input.userId);
          return ok ? candidate : null;
        } catch (error) {
          // Defence in depth: the port fails closed itself, but a resolver must never propagate a
          // failure into the search response.
          this.logger.warn(
            `Intent availability threw for ${candidate.definition.id} - withholding it: ${
              error instanceof Error ? error.message : 'unknown error'
            }`
          );
          return null;
        }
      })
    );

    return available
      .filter((candidate): candidate is ScoredIntent => candidate !== null)
      .slice(0, MAX_INTENT_SUGGESTIONS)
      .map((candidate) => this.toDto(candidate));
  }

  /**
   * Scores one catalogue entry. Returns `null` when the entry must not appear — below the score
   * floor, or without enough evidence to explain the query at all.
   */
  private scoreOne(
    definition: IntentDefinition,
    query: string,
    tokens: readonly string[],
    queryEmbedding: readonly number[] | null,
    vectors: ReadonlyMap<string, readonly (readonly number[])[]>
  ): ScoredIntent | null {
    const profile = this.profiles.get(definition.id);
    if (!profile) return null;

    const lexical = scoreIntentLexically(tokens, query, profile, this.index);
    const semantic = this.semanticSimilarity(queryEmbedding, vectors.get(definition.id));

    // `intentEvidence` reports WHICH arm produced support. Admission happens one level up, in
    // `resolve`, because it is COMPETITIVE — it needs the best score in the field to judge a member
    // of it — and a per-candidate function here could not see that.
    const evidence = intentEvidence(lexical, semantic);
    const score = scoreIntent(applyPhraseBonus(lexical), semantic);

    return {
      definition,
      lexicalEvidence: lexical.evidence,
      score,
      matched: lexical.matched,
      evidence,
      semantic,
    };
  }

  /**
   * The best cosine similarity against an intent's utterances, or `null` when the semantic arm
   * cannot speak at all (no query vector, no cached vectors, or a width mismatch).
   *
   * `null` and `0` mean different things on purpose: `null` is "no semantic evidence available",
   * `0` would silently claim that the vectors were compared and found orthogonal.
   */
  private semanticSimilarity(
    queryEmbedding: readonly number[] | null,
    vectors: readonly (readonly number[])[] | undefined
  ): number | null {
    if (!queryEmbedding || queryEmbedding.length === 0) return null;
    if (!vectors || vectors.length === 0) return null;

    let best = 0;
    for (const vector of vectors) {
      const similarity = cosineSimilarity(queryEmbedding, vector);
      if (similarity > best) best = similarity;
    }

    return best;
  }

  /** The wire shape. `moduleId` is OMITTED for personal surfaces rather than sent as `null`. */
  private toDto(candidate: ScoredIntent): IntentSuggestionDto {
    const { definition } = candidate;

    return {
      id: definition.id,
      label: definition.label,
      description: definition.description,
      route: definition.route,
      ...(definition.moduleId === undefined ? {} : { moduleId: definition.moduleId }),
      reason: this.reasonFor(candidate),
      matchedTerms: candidate.matched,
      // Four decimals: enough to order suggestions deterministically, and no more precision than
      // a score nobody should read as a probability deserves.
      score: Number(candidate.score.toFixed(4)),
      confidence: intentConfidence(candidate.score),
      matchedBy: candidate.evidence,
    };
  }

  /**
   * The Persian "why". Two shapes only, because the DTO promises a reason and a reason that is a
   * template of nothing is worse than the curated sentence.
   */
  private reasonFor(candidate: ScoredIntent): string {
    if (candidate.matched.length === 0) return candidate.definition.reason;

    const quoted = candidate.matched.map((term) => `«${term}»`).join('، ');
    return `${quoted} با این قابلیت مطابقت دارد.`;
  }
}
