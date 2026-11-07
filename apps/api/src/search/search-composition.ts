import type { SearchSourceType } from '../generated/core-client';
import { RESULT_IDENTITY_SCORE_EPSILON } from './search.constants';
import type { SearchResultDto } from './search.types';
import {
  searchResultIdentityKey,
  type SearchResultIdentity,
} from '../platform/search-source/result-identity';
import type { SearchSourceIdentityRepresentation } from '../platform/search-source/search-source.contract';

/**
 * PHASE HR-SEARCH-5: RESULT COMPOSITION — turning two independently authorized cards for one subject
 * into one card, without merging records and without deciding anything a source already decided.
 *
 * WHY THIS IS A SEPARATE MODULE FROM `search-ranking.ts`. Ranking answers "how relevant is this row".
 * Composition answers "is this row the same subject as that one". They are different questions with
 * different failure modes, and folding the second into the first is how a ranking formula gains an
 * identity rule nobody asked for. `search-ranking.ts` is therefore untouched by this phase, and the
 * brief's promise that the hybrid formula is not rewritten stays visibly true.
 *
 * WHAT IT IS GIVEN, AND WHY THAT ORDER MATTERS. Entries arrive AFTER both authorizers have answered,
 * carrying only DTOs the actor is already allowed to see plus an INTERNAL grouping key. So this stage
 * cannot see a record the actor cannot read, cannot un-authorize anything, and cannot resurrect a row
 * that authorization dropped. Its only power is to REMOVE a card that duplicates another card it was
 * given — never to add one, and never to substitute one it was not given.
 *
 * IT NEVER MERGES FIELDS. The surviving card is one source's own authorized result, verbatim. There is no
 * combining of two modules' snippets: every displayed field on the surviving card passed its OWN source's
 * authorization and privacy contract, which is the only way a composed result cannot become a screen on
 * which two modules' fields were spliced together.
 */

/**
 * PHASE SEARCH-CORRESPONDENCE-2: COLLAPSES THE ROWS OF ONE INDEXED ENTITY INTO ONE CARD.
 *
 * THE PROBLEM. An entity whose content is larger than one index row is indexed as several rows — passages.
 * Retrieval scores each passage on its own, so ONE letter can arrive as five results, five entries in
 * `count`, five cards that all open the same page, and a `hasMore` that shifts with content length. That
 * is a fact about storage leaking into the response.
 *
 * THE RULE, AND WHY IT IS SO SMALL. A source states, per authorized entry, which entity that entry is a
 * part of (`aggregateEntityId`). Entries that state nothing pass straight through: for every source that
 * does not chunk the array is returned UNCHANGED, so no existing result, order or count moves. Entries
 * that DO state one are grouped by (source, aggregate id) and the FIRST of each group survives.
 *
 * FIRST MEANS BEST, BECAUSE OF WHERE THIS RUNS. The caller sorts by score before composing and calls this
 * on that sorted array, so the surviving card is the HIGHEST-SCORING passage — the one whose region best
 * answers the query, with its own snippet. Ties are broken by the caller's deterministic order (score,
 * then `sourceId`), never by database row order.
 *
 * IT REMOVES AND NEVER ADDS. Every survivor is one source's own authorized result, verbatim: no field is
 * merged and no score is summed. An unauthorized passage cannot reach this function at all, because it is
 * given only results that have already passed their own source's authorization.
 */
export function collapseAggregatedEntries<T extends ComposableResult>(
  entries: readonly T[]
): { results: T[]; removed: number } {
  const seen = new Set<string>();
  const results: T[] = [];

  for (const entry of entries) {
    const aggregateEntityId = entry.aggregateEntityId;

    if (!aggregateEntityId) {
      results.push(entry);
      continue;
    }

    // NUL-joined with the source, so two sources that happen to hold the same opaque id cannot collapse
    // each other's cards — the same rule `externalCandidateKey` uses for its own key.
    const key = `${originOf(entry.result)}\u0000${aggregateEntityId}`;
    if (seen.has(key)) continue;

    seen.add(key);
    results.push(entry);
  }

  return { results, removed: entries.length - results.length };
}
/** One candidate for composition: an authorized result, its internal identity, its declared role. */
export interface ComposableResult {
  readonly result: SearchResultDto;
  /**
   * The INTERNAL grouping key, or `null` when this result's source claimed none.
   *
   * `null` is a real state and not a wildcard: a result with no identity is NEVER grouped, so an
   * unrelated row can never be absorbed into somebody else's group.
   */
  readonly identity: SearchResultIdentity | null;
  /** The representative role the result's source declared, or `null` for "no opinion". */
  readonly representation: SearchSourceIdentityRepresentation | null;
  /**
   * The entity this result is a PART of, when its source indexed one entity as several rows. `null`/
   * absent is the ordinary case: this result IS the entity. Read by `collapseAggregatedEntries`, which
   * keeps one card per aggregate id; never serialized.
   */
  readonly aggregateEntityId?: string | null;
}

/** What one composition pass did. Counts only: no ids, no names, nothing a log could leak. */
export interface SubjectComposition {
  /** The results to page, in the order they were given. */
  readonly results: SearchResultDto[];
  /** Duplicate cards removed because a verified identity matched. */
  readonly removed: number;
  /**
   * Groups left UNGROUPED because the link could not be trusted to be one-to-one.
   *
   * Reported rather than silently resolved: an ambiguous link means two records map to one subject, and
   * choosing between them would be exactly the arbitrary merge the phase forbids. The count is logged;
   * the records stay visible.
   */
  readonly ambiguousGroups: number;
}

/**
 * THE REPRESENTATIVE ROLE OF THE PLATFORM'S OWN SOURCES.
 *
 * A REGISTERED source declares this in its descriptor, and the registry validates the declaration before
 * the source can register at all. The platform's own sources have no descriptor: they are served by the
 * Core indexer and by `SearchAuthorizer`, which re-reads Core tables directly. Their declarations therefore
 * live HERE, in the platform's own vocabulary, rather than being invented at the point of comparison.
 *
 * `USER` is `ACCOUNT`, and that is a statement of fact about what the row IS: a Core `User` is a login
 * identity, and the row keyed by its id is that account. It is not a statement about importance — a source
 * that represented a person better than an account would outrank it, which is exactly what the directory's
 * `RECORD` declaration does.
 *
 * A source absent from this map has NO OPINION and never wins a tie, which is the honest default for a
 * platform source whose entity is neither an account nor a record about a person.
 */
const PLATFORM_RESULT_IDENTITY_REPRESENTATIONS: Partial<
  Record<SearchSourceType, SearchSourceIdentityRepresentation>
> = {
  USER: 'ACCOUNT',
};

/**
 * The declared representative role of a PLATFORM source, or `null` when the platform declares none.
 *
 * A plain lookup, never a guess: an unlisted source type answers `null` rather than a default role, because
 * a default would silently decide a tie for a source nobody made a claim about.
 */
export function platformIdentityRepresentation(
  sourceType: SearchSourceType
): SearchSourceIdentityRepresentation | null {
  return PLATFORM_RESULT_IDENTITY_REPRESENTATIONS[sourceType] ?? null;
}

/**
 * Which source produced a result, as one comparable string.
 *
 * External results carry their `sourceKey`; platform results carry none, so their `sourceType` stands in.
 * The two spaces cannot collide (`USER` versus `hr.employee-directory`) and the value is used only to
 * answer "did ONE source contribute two cards to this group", which is the ambiguity test.
 */
function originOf(result: SearchResultDto): string {
  return result.sourceKey ?? (result.sourceType as SearchSourceType);
}

/**
 * The declared-role order inside a near-tie.
 *
 * RECORD before ACCOUNT before "no opinion". This is the whole of the representative policy: a source
 * that says "my entity is a record ABOUT the subject" beats one that says "my entity IS the subject's
 * account", and a source that says nothing never wins. It is a closed three-value order, so no module can
 * express a preference the platform did not define.
 */
function roleRank(representation: SearchSourceIdentityRepresentation | null): number {
  if (representation === 'RECORD') return 0;
  if (representation === 'ACCOUNT') return 1;
  return 2;
}

/**
 * Deterministic, content-free tie-break: which card wins when both relevance AND declared role agree.
 *
 * It is arbitrary ON PURPOSE and documented as such — something has to be, or the choice would depend on
 * the order Postgres happened to return rows in, which is not a policy. It compares the source's own
 * identifiers (never a title, a snippet, a score or a date), so it cannot be influenced by any content the
 * query could steer.
 */
function tieBreakKey(entry: ComposableResult): string {
  return `${originOf(entry.result)}\u0000${entry.result.sourceId}`;
}

/**
 * PHASE HR-SEARCH-5: picks ONE representative per verified identity group, and keeps everything it cannot
 * verify.
 *
 * THE FIVE DECISIONS THIS FUNCTION MAKES, IN ORDER, AND THEIR REASONS:
 *
 *  1. A RESULT WITH NO IDENTITY IS NEVER TOUCHED. Grouping is opt-in per source: nothing is inferred from
 *     a name, a code, an email or a phone number, and two sources that merely look alike stay two cards.
 *
 *  2. A GROUP OF ONE IS ITS OWN REPRESENTATIVE. Nothing is removed, so a search whose sources cannot
 *     answer the identity question behaves EXACTLY as it did before this phase — same results, same
 *     order, same counts.
 *
 *  3. AN AMBIGUOUS GROUP IS NOT DEDUPLICATED AT ALL. If one source contributed two cards to the same
 *     group, the identity claim is not one-to-one in the data (an account linked to two personnel records,
 *     say), and collapsing them would arbitrarily destroy one of them. Every member stays visible and the
 *     group is COUNTED as ambiguous so an operator learns the link needs attention.
 *
 *  4. RELEVANCE DECIDES FIRST. The higher final weighted score wins. A more relevant card is never
 *     displaced by a less relevant one because of a role declaration.
 *
 *  5. ONLY WITHIN `RESULT_IDENTITY_SCORE_EPSILON` DOES THE DECLARED ROLE DECIDE, and after that a
 *     content-free identifier. The epsilon is a NUMERICAL identity threshold, not a relevance band: it
 *     merges scores that ARE the same score, and the measured score distribution of this corpus spreads
 *     genuinely different relevance levels far wider than it.
 *
 * PURE. No database, no clock, no configuration, no ordering dependence: the same input produces the same
 * output, which is what lets the winner policy be pinned by a unit test instead of observed in production.
 */
export function composeDistinctSubjects(entries: readonly ComposableResult[]): SubjectComposition {
  if (entries.length === 0) return { results: [], removed: 0, ambiguousGroups: 0 };

  const groups = new Map<string, ComposableResult[]>();
  const singletons: ComposableResult[] = [];

  for (const entry of entries) {
    if (!entry.identity) {
      singletons.push(entry);
      continue;
    }

    const key = searchResultIdentityKey(entry.identity);
    const group = groups.get(key);
    if (group) group.push(entry);
    else groups.set(key, [entry]);
  }

  const keep = new Set<ComposableResult>(singletons);
  let removed = 0;
  let ambiguousGroups = 0;

  for (const group of groups.values()) {
    if (group.length === 1) {
      keep.add(group[0]);
      continue;
    }

    // (3) Ambiguity: one source contributing twice means the link is not one-to-one in the data.
    const origins = new Set<string>();
    let ambiguous = false;
    for (const entry of group) {
      const origin = originOf(entry.result);
      if (origins.has(origin)) {
        ambiguous = true;
        break;
      }
      origins.add(origin);
    }

    if (ambiguous) {
      ambiguousGroups += 1;
      for (const entry of group) keep.add(entry);
      continue;
    }

    // (4)/(5) One representative.
    const winner = [...group].sort((left, right) => {
      const byScore = right.result.score - left.result.score;
      if (Math.abs(byScore) > RESULT_IDENTITY_SCORE_EPSILON) return byScore;

      const byRole = roleRank(left.representation) - roleRank(right.representation);
      if (byRole !== 0) return byRole;

      return tieBreakKey(left).localeCompare(tieBreakKey(right));
    })[0];

    keep.add(winner);
    removed += group.length - 1;
  }

  return {
    // Original order preserved: the caller already sorts by a total order (score, then sourceId), and
    // preserving the input order keeps this function's output independent of Map iteration quirks.
    results: entries.filter((entry) => keep.has(entry)).map((entry) => entry.result),
    removed,
    ambiguousGroups,
  };
}
