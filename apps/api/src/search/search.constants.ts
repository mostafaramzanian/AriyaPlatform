/**
 * Phase 49J: every tunable number in Global Search, in one place.
 *
 * NO NUMERIC LITERAL APPEARS IN THE QUERY OR RANKING CODE. A bare `0.6` in a
 * scoring expression is unreviewable — nobody can tell whether it is a weight, a
 * threshold or a typo — and two such literals that must sum to 1 will eventually
 * drift apart. Every value here carries the reason it has that magnitude.
 */

import type { SearchSourceType } from '../generated/core-client';

/**
 * Phase P-SEARCH-SOURCE: the marker `SearchSourceType` member for rows
 * contributed by an INDEPENDENT bounded context through the Platform Search
 * Source contract (`src/platform/search-source/`).
 *
 * ONE member, not one per module, deliberately. A per-module member would make
 * every future participant a Core schema migration AND a platform switch case
 * AND a hand-decided ranking weight; the contract instead carries the source's
 * own identity in `SearchDocument.sourceKey`. `EXTERNAL` therefore appears in
 * this file — the search capability's vocabulary — and nowhere as a business
 * concept.
 */
export const EXTERNAL_SEARCH_SOURCE_TYPE = 'EXTERNAL' as const;

/**
 * Every source type the PLATFORM itself owns and indexes (the eight 49J sources).
 *
 * `Exclude`, not a second list: the platform sources are whatever the enum
 * declares MINUS the one marker, so adding a platform source still means adding a
 * schema member, an indexer projection, an authorization rule and a weight — all
 * compile errors until done — while `EXTERNAL` rows are never processed by the
 * platform's own indexer or authorizer at all.
 */
export type PlatformSearchSourceType = Exclude<
  SearchSourceType,
  typeof EXTERNAL_SEARCH_SOURCE_TYPE
>;

/**
 * The cosine similarity at or above which a SEMANTIC-ONLY candidate is admitted as a result.
 *
 * WHAT IT FIXES, MEASURED. The vector arm always has a nearest neighbour — that is what a
 * nearest-neighbour index does — so before this floor a nonsense query («qqzzxxnomatch») returned
 * rows whose similarity was indistinguishable from zero, presented as matches, with no highlight
 * and no lexical evidence behind any of them. The floor is what turns "the index answered" into
 * "there is something here".
 *
 * WHY IT IS NOT AN ARBITRARY NUMBER, AND WHY IT MUST STILL BE RE-CALIBRATED PER MODEL. It comes
 * from the score distribution measured over the labelled evaluation set
 * (`persian-record-quality.e2e-spec.ts` prints the whole table on every run). On that set:
 *
 *   every UNRELATED query        0.00-0.13 («qqzzxxnomatch», «طرز تهیه غذای ساده», «۸۸۸۸۸», …)
 *   an identifier that exists nowhere  0.19   («E-9999»)
 *   the semantic-only query      0.81     («تعطیلات سالانه» → the annual-leave rows)
 *   exact lexical matches        0.81–0.91
 *
 * (The unrelated column is a RANGE rather than a zero because the double's hashed tail can collide
 * with a corpus token, which moves the top neighbour by about a tenth between runs. A single
 * collision cannot reach this floor: one shared hashed dimension of a multi-token document
 * contributes at most ~0.2. Both readings are far below the line, which is the point.)
 *
 * so the line sits with a wide margin above the noise cluster and below every genuine semantic
 * match. A COSINE SIMILARITY'S SCALE IS A PROPERTY OF THE EMBEDDING MODEL, so a different model
 * requires re-measuring this constant: it is calibrated against the vectors this deployment
 * actually produces, not against a general claim about embeddings. The e2e suite asserts both
 * halves of that statement — every unrelated query below the floor, the semantic-only query above
 * it — so a model swap that invalidates the number fails a test rather than silently degrading
 * recall or re-admitting gibberish.
 *
 * IT NEVER TOUCHES THE LEXICAL SIDE. The floor is applied ONLY to candidates the vector arm produced
 * on its own: an exact document number, an employee code or a strong lexical hit is admitted by the
 * arm that found it, and a row found by both arms keeps its lexical score whatever its similarity.
 * That is why the filter runs at the arm boundary in `SearchService` and not over the merged set.
 */
export const MIN_SEMANTIC_RESULT_SIMILARITY = 0.35;

/**
 * The arm-native score of an EXACT identifier match (see `query-identifiers.ts` and
 * `SearchRepository.identifierCandidates`).
 *
 * WHY AN IDENTIFIER HIT IS WORTH THE TOP OF THE SCALE, AND WHY IT IS NOT `ts_rank_cd`.
 * `ts_rank_cd` measures COVER DENSITY: the share of a document's terms the query reaches. It says
 * nothing about whether an identifier matched, and it DROPS as the document grows — measured on the
 * evaluation corpus, `E-1042`'s leave rows reach it at about 0.09 while sharing the code the caller
 * typed token for token, in order, adjacent. A number that goes down as a document gets more
 * complete is the wrong instrument for an exact match, and using it would place a code query BELOW
 * a weakly-related semantic neighbour (a 0.30 similarity outranks 0.09 on a 0.7/0.3 split).
 *
 * An identifier match is ALL-OR-NOTHING: the phrase `'e' <-> '1042'` either is in the stored vector
 * or it is not, so the arm reports the strongest evidence the index can express rather than a
 * density. It is a score, not a permission: the row still passes tenant scoping, source
 * availability, its owning source's authorization and the platform's snippet path — an extracted
 * identifier is a RETRIEVAL HINT, never proof the caller may read the row.
 *
 * IT CANNOT AFFECT ANY OTHER QUERY, which is why it is safe to put at the top of the scale: the arm
 * runs only when a registered identifier FORMAT was recognised in the query text
 * (`extractQueryIdentifiers`), so a query with no code in it pays no cost and changes no score.
 * Measured effect on the evaluation set: the identifier cases move; every other case is untouched.
 */
export const IDENTIFIER_MATCH_SCORE = 1;

/**
 * How many distinct identifiers one query may be searched for.
 *
 * BOUNDED WORK, NOT A HEDGE. Each identifier costs one more `phraseto_tsquery` branch in one
 * statement, and a search box is not a batch lookup: a query naming more than a handful of codes is
 * either a paste of a document or someone probing, and neither should turn into an unbounded
 * statement. The first candidates in the text are kept, in order, deterministically.
 */
export const MAX_QUERY_IDENTIFIERS = 3;

/**
 * Weight of the LEXICAL signal in the hybrid score.
 *
 * Higher than the semantic weight, deliberately. Lexical matching is EXACT and
 * EXPLAINABLE: a hit means the user's own words are in the document, which is what
 * someone typing a ticket number, a colleague's surname or a project name actually
 * wants. Semantic similarity is a recall aid for paraphrase, not a precision tool.
 *
 * LEXICAL_WEIGHT + SEMANTIC_WEIGHT = 1, asserted by the unit tests, so a hybrid
 * score is always comparable with a lexical-only score on the same [0,1] scale —
 * which is what lets the degraded branch fall back without rescaling anything.
 */
export const LEXICAL_WEIGHT = 0.7;

/** Weight of the SEMANTIC signal. See `LEXICAL_WEIGHT` for why it is the smaller. */
export const SEMANTIC_WEIGHT = 0.3;

/**
 * Multiplier applied to a source the caller did not explicitly ask for.
 *
 * A "global" search is dominated by whichever source happens to be largest, which
 * in this corpus is messaging. This keeps low-signal, high-volume sources
 * (notifications, reminders — B-class, lexical-only, machine-generated text) from
 * burying a matching ticket or survey. It is a RANKING nudge and never a filter:
 * an optional-source row still appears, just lower.
 */
export const OPTIONAL_SOURCE_WEIGHT = 0.6;

/** Full weight, for a primary source. Named so the ranking code has no `1` in it. */
export const PRIMARY_SOURCE_WEIGHT = 1;

/**
 * Per-source multipliers, applied after the hybrid score.
 *
 * Rationale, source by source:
 *  - TICKET / SURVEY / TICKET_COMMENT / MESSAGE — authored, intentional content.
 *    Primary weight.
 *  - CONVERSATION — a group title is a label, not content; it matches on very few
 *    tokens, so `ts_rank_cd` flatters it. Optional weight keeps a two-word group
 *    name from outranking a ticket that discusses the same subject at length.
 *  - NOTIFICATION / REMINDER — largely machine-generated, and the user has already
 *    seen them in their own inboxes. Optional weight.
 *  - USER — a directory hit is high-value when it matches (a name is unambiguous),
 *    so it keeps primary weight.
 */
export const SOURCE_WEIGHTS = {
  TICKET: PRIMARY_SOURCE_WEIGHT,
  TICKET_COMMENT: PRIMARY_SOURCE_WEIGHT,
  SURVEY: PRIMARY_SOURCE_WEIGHT,
  MESSAGE: PRIMARY_SOURCE_WEIGHT,
  CONVERSATION: OPTIONAL_SOURCE_WEIGHT,
  NOTIFICATION: OPTIONAL_SOURCE_WEIGHT,
  REMINDER: OPTIONAL_SOURCE_WEIGHT,
  USER: PRIMARY_SOURCE_WEIGHT,
} as const;

/**
 * Phase P-SEARCH-SOURCE: the two ranking classes an EXTERNAL source may declare.
 *
 * WHY A CLASS AND NOT A NUMBER: a new source's ranking priority is a platform
 * decision with a written rationale per source (see above), and a contributing
 * module may not choose a multiplier — that would let it promote itself above
 * platform content by editing its own descriptor. The platform therefore exposes
 * exactly the classes it already implements, each mapped to the multiplier it
 * already uses:
 *
 *   PRIMARY    → `PRIMARY_SOURCE_WEIGHT`    (authored, intentional content)
 *   SUPPORTING → `OPTIONAL_SOURCE_WEIGHT`   (a nudge down, never a filter)
 *
 * NO NEW NUMERIC VALUE IS INTRODUCED BY THIS MECHANISM, and adding a third class
 * would require a platform decision — not a module declaration. Which class a
 * GIVEN future source declares is that source's own phase decision, recorded in
 * its registration; the contract cannot pre-empt it and does not guess it.
 */
export const SEARCH_WEIGHT_CLASSES = ['PRIMARY', 'SUPPORTING'] as const;

export type SearchWeightClass = (typeof SEARCH_WEIGHT_CLASSES)[number];

/**
 * Class → multiplier. The values are the EXISTING constants above, referenced —
 * not re-typed — so the two cannot drift and no new magnitude enters the system.
 */
export const SEARCH_WEIGHT_CLASS_FACTORS = {
  PRIMARY: PRIMARY_SOURCE_WEIGHT,
  SUPPORTING: OPTIONAL_SOURCE_WEIGHT,
} as const;

/**
 * How many candidates each retrieval arm may return from Postgres.
 *
 * OVER-FETCH IS MANDATORY, not an optimization: authorization runs AFTER retrieval
 * (the index is not an authorization boundary), so an arbitrary fraction of
 * candidates will be discarded. Fetching only `limit` rows would return a
 * half-empty page whenever the caller cannot see the top hits.
 *
 * Bounded, and that matters more than the exact value: without a bound, a common
 * token would drag the entire table through the authorization loop.
 */
export const LEXICAL_CANDIDATE_LIMIT = 120;

/** Same bound for the vector arm. HNSW cost grows with the requested neighbour count. */
export const SEMANTIC_CANDIDATE_LIMIT = 60;

/**
 * Hard cap on candidates entering the authorization stage, after merge and dedupe.
 *
 * The authorization stage issues a bounded number of grouped queries (one per source
 * type, never one per row — see SearchService), but every candidate still costs
 * work, so the merged set is truncated by score before that stage runs.
 */
export const MAX_MERGED_CANDIDATES = 150;

/**
 * Phase HR-SEARCH-5: how close two scores must be before the RESULT COMPOSITION stage
 * treats them as the same score and lets the source's declared representative role
 * decide which card survives.
 *
 * A NUMERICAL IDENTITY THRESHOLD, NOT A RELEVANCE BAND. It answers "are these two
 * numbers the same number after a float pipeline", so it must sit above accumulated
 * float error and far below any difference a relevance judgement is made of. The
 * scores this stage compares are `min-max` normalized weights over a bounded corpus,
 * so agreement to six decimals means the underlying evidence agreed.
 *
 * WHY IT CANNOT DISPLACE A MORE RELEVANT CARD. It is only consulted AFTER the score
 * comparison, and only to decide that comparison was a tie: a pair differing by more
 * than this is settled by score alone, whatever roles the sources declared. A pair
 * differing by LESS than this is, by measurement, the same card scored twice — the
 * same document reached through two sources lands on the same normalized score — so
 * there is no relevance ranking being overridden, only a tie being broken.
 */
export const RESULT_IDENTITY_SCORE_EPSILON = 1e-6;

/** Default page size when the caller does not ask for one. */
export const DEFAULT_SEARCH_LIMIT = 20;

/**
 * Maximum page size. CAPPED, NOT REJECTED, matching `DirectoryService` and
 * `SupportService`: an oversized request is bounded rather than turned into a 400.
 */
export const MAX_SEARCH_LIMIT = 50;

/**
 * Maximum accepted query length, mirroring `DirectoryQueryDto.q`.
 *
 * Also the embedding cost bound: the query is sent to the embedding provider, so an
 * unbounded string would be an unbounded API call.
 */
export const MAX_QUERY_LENGTH = 120;

/**
 * Minimum normalized query length. One character matches nearly every document and
 * produces a ranking that is pure noise, so it is refused before any query runs.
 */
export const MIN_QUERY_LENGTH = 2;

/**
 * PHASE SEARCH-14: the shortest FINAL TOKEN that may be expanded into a prefix match.
 *
 * THE SAME MAGNITUDE AS `MIN_QUERY_LENGTH`, AND FOR THE SAME MEASURED REASON. A one-character
 * prefix («م») is not a search: on a Persian corpus it expands to a large fraction of the
 * vocabulary, so the candidate cap (`LEXICAL_CANDIDATE_LIMIT`) would fill with rows whose only
 * claim is that somewhere in a long document a word begins with that letter. Two characters is
 * where a Persian query starts to name something («نا» → نامه، «مر» → مرخصی) — which is exactly
 * the acceptance case this phase was opened for.
 *
 * IT IS DELIBERATELY A SEPARATE CONSTANT FROM `MIN_QUERY_LENGTH` even though the values agree
 * today. One bounds the QUERY (the DTO refuses anything shorter, and the service re-checks the
 * normalized form); this one bounds an EXPANSION (which tokens are allowed to become `:*`).
 * Tying them together would mean that relaxing the query floor for a future reason silently
 * widened prefix expansion too, which is a different decision with a different blast radius.
 */
export const MIN_PREFIX_LENGTH = 2;

/**
 * PHASE SEARCH-14: how many tokens of a query may take part in the prefix arm.
 *
 * THE ARM ANDS ITS TOKENS (see `prefix-query.ts`), so this bounds the length of the generated
 * `tsquery` expression rather than the amount of text read: a pasted paragraph would otherwise
 * build a hundred-term query that the planner must satisfy term by term, for a result ranking
 * nobody can act on. Twelve is comfortably above any query a person types into one box.
 *
 * THE FIRST TOKENS ARE KEPT AND THE OTHERS DROPPED, never a middle slice: the LAST token is the
 * one being typed (so it must survive), and the tokens before it are the context that makes that
 * last token mean something. Truncation happens between those two, in `prefix-query.ts`.
 */
export const MAX_QUERY_TOKENS = 12;

/**
 * PHASE SEARCH-14: the multiplier applied to a PREFIX-arm candidate's lexical score.
 *
 * WHY A DISCOUNT AT ALL. The prefix arm answers a weaker question than the plain arm. «مر» does
 * not occur in «مرخصی» as a lexeme — the plain arm would never return that row — and the prefix
 * arm returns it because «مرخصی» BEGINS with «مر». That is the feature, and it is also less
 * evidence than an exact lexeme match, so a row reached only by expansion must not outrank a row
 * the exact arm found on the same `ts_rank_cd`.
 *
 * WHY 0.9 AND NOT SOMETHING DRAMATIC. `ts_rank_cd` is saturated by `saturateLexicalRank`
 * (`x/(1+x)`) before it is multiplied, so the factor acts on an already-compressed scale: 0.9
 * moves a prefix hit just below an equally-ranked exact hit and never below a strictly better
 * one. A smaller factor would start reordering genuine matches against each other, which is a
 * ranking bug dressed as a relevance preference.
 *
 * IT IS APPLIED PER CANDIDATE, AT THE ARM BOUNDARY, and never as a post-hoc re-rank: a row found
 * by BOTH arms keeps the higher score (`mergeLexicalArms` takes the MAX), which is what makes the
 * discount unable to demote a row the exact arm already placed.
 */
export const PREFIX_MATCH_SCORE_FACTOR = 0.9;

/**
 * PHASE SEARCH-14: tsquery's prefix operator, appended to the final lexeme only.
 *
 * A NAMED CONSTANT because it is a piece of QUERY SYNTAX that must be produced in exactly one
 * place (`prefix-query.ts`) and never assembled at a call site. It is not a tunable: it is the
 * operator `tsquery` documents for prefix matching.
 */
export const TSQUERY_PREFIX_OPERATOR = ':*';

/** Characters of context in a snippet. Long enough to read, short enough not to be an export. */
export const SNIPPET_LENGTH = 160;

/** Characters kept before the first matched token, so a match is never flush against the edge. */
export const SNIPPET_LEAD = 40;

/** Ellipsis marker for a truncated snippet. */
export const SNIPPET_ELLIPSIS = '…';

/**
 * Embedding width. Must match the provider contract (`text-embedding-3-small`) AND
 * the `vector(1536)` column; a mismatch is refused rather than truncated or padded,
 * because a resized vector is not the same point in space.
 */
export const EMBEDDING_DIMENSIONS = 1536;

/**
 * How many rows one indexer batch projects.
 *
 * Bounded so a full rebuild streams instead of loading a table into memory, and so
 * one batch is a reasonable transaction.
 */
export const INDEX_BATCH_SIZE = 200;

/**
 * The retrieval mode reported to the client.
 *
 * `HYBRID` — lexical + semantic, both arms ran.
 * `LEXICAL` — semantic retrieval was unavailable and results are lexical only.
 *
 * The client is told WHICH mode produced the results and never WHY: the reason
 * involves provider identity and credential state, which no search caller is
 * entitled to. `degraded` is the flag the UI actually branches on.
 */
export const SEARCH_MODE = {
  HYBRID: 'HYBRID',
  LEXICAL: 'LEXICAL',
} as const;

export type SearchMode = (typeof SEARCH_MODE)[keyof typeof SEARCH_MODE];
