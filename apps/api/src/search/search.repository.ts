import { Injectable } from '@nestjs/common';
import { Prisma, type SearchSourceType } from '../generated/core-client';
import { PrismaService } from '../database/prisma.service';
import {
  cosineDistanceToSimilarity,
  saturateLexicalRank,
  type RetrievedCandidate,
} from './search-ranking';
import {
  EMBEDDING_DIMENSIONS,
  IDENTIFIER_MATCH_SCORE,
  LEXICAL_CANDIDATE_LIMIT,
  PREFIX_MATCH_SCORE_FACTOR,
  SEMANTIC_CANDIDATE_LIMIT,
} from './search.constants';

/**
 * Phase 49J: the raw-SQL retrieval arms.
 *
 * RAW SQL IS UNAVOIDABLE HERE, not a shortcut. Prisma has no representation for
 * `tsvector`, `plainto_tsquery`, `ts_rank_cd`, `@@` or pgvector's `<=>`, and the
 * columns are declared `Unsupported(...)` for exactly that reason. Every value is
 * still parameterised through `Prisma.sql` — no user input is ever concatenated into
 * a statement, and neither arm interpolates an identifier.
 *
 * NEITHER ARM IS AN AUTHORIZATION BOUNDARY. Both return candidates only; the caller
 * re-reads each one from its authoritative table and applies that source's rule. The
 * only predicate applied here that has security weight is the tenant filter, and it
 * is applied redundantly rather than relied upon.
 */

/** Row shape returned by the lexical statement. */
interface LexicalRow {
  sourceType: SearchSourceType;
  sourceKey: string;
  sourceId: string;
  tenantId: string | null;
  rank: number;
}

/** Row shape returned by the semantic statement. */
interface SemanticRow {
  sourceType: SearchSourceType;
  sourceKey: string;
  sourceId: string;
  tenantId: string | null;
  distance: number;
}

@Injectable()
export class SearchRepository {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * EXACT-EQUALITY tenant predicate.
   *
   * `IS NULL` for a null-tenant caller and `= $tenant` otherwise. NEVER
   * `("tenantId" IS NULL OR "tenantId" = $tenant)`: that reads like leniency and is
   * in fact a cross-tenant leak, because it would show every tenant-less row —
   * including rows belonging to users who simply have no tenant assigned — to a
   * caller inside a tenant.
   */
  private tenantPredicate(tenantId: string | null): Prisma.Sql {
    return tenantId === null
      ? Prisma.sql`d."tenantId" IS NULL`
      : Prisma.sql`d."tenantId" = ${tenantId}`;
  }

  /** Optional single-source narrowing. Cannot widen anything. */
  private sourcePredicate(sourceType?: SearchSourceType): Prisma.Sql {
    return sourceType
      ? Prisma.sql`AND d."sourceType" = ${sourceType}::"SearchSourceType"`
      : Prisma.empty;
  }

  /**
   * LEXICAL arm: GIN-indexed full-text match, ranked by `ts_rank_cd`.
   *
   * `plainto_tsquery`, not `to_tsquery` or `websearch_to_tsquery`:
   *  - `to_tsquery` requires the caller to supply valid operator syntax and RAISES on
   *    malformed input, so a user typing `a & ` would produce a 500;
   *  - `websearch_to_tsquery` invents a mini-language (quotes, `or`, `-`) that this UI
   *    does not document and that behaves oddly on Persian text;
   *  - `plainto_tsquery` ANDs the terms and cannot fail on any input, which is the
   *    right contract for a single search box.
   *
   * The query text is the ALREADY-NORMALIZED string, and `'simple'` matches the
   * configuration the stored generated column used. Both halves of that sentence are
   * load-bearing: a different configuration, or un-normalized input, silently stops
   * matching.
   *
   * `ts_rank_cd` rather than `ts_rank`: cover density rewards documents where the
   * query terms appear CLOSE TOGETHER, which is what relevance means for a phrase
   * typed into one box.
   */
  async lexicalCandidates(
    normalizedQuery: string,
    tenantId: string | null,
    sourceType?: SearchSourceType
  ): Promise<RetrievedCandidate[]> {
    const rows = await this.prisma.$queryRaw<LexicalRow[]>(Prisma.sql`
      SELECT d."sourceType" AS "sourceType",
             d."sourceKey"  AS "sourceKey",
             d."sourceId"   AS "sourceId",
             d."tenantId"   AS "tenantId",
             ts_rank_cd(d."searchVector", q.query) AS rank
      FROM "SearchDocument" d,
           plainto_tsquery('simple', ${normalizedQuery}) AS q(query)
      WHERE d."searchVector" @@ q.query
        AND ${this.tenantPredicate(tenantId)}
        ${this.sourcePredicate(sourceType)}
      ORDER BY rank DESC, d."sourceId" ASC
      LIMIT ${LEXICAL_CANDIDATE_LIMIT}
    `);

    return rows.map((row) => ({
      sourceType: row.sourceType,
      sourceKey: row.sourceKey,
      sourceId: row.sourceId,
      tenantId: row.tenantId,
      score: saturateLexicalRank(Number(row.rank)),
    }));
  }

  /**
   * PHASE SEARCH-14: the PREFIX arm — the same GIN index, asked a weaker and more useful question.
   *
   * `to_tsquery`, not `plainto_tsquery`, and that is the whole point of a separate arm. The text
   * this receives is BUILT BY `prefix-query.ts` from sanitized lexemes and is the ONLY place in
   * the platform where a tsquery operator is written by hand: for «مرخصی نام» it is
   * `مرخصی & نام:*`. `plainto_tsquery` cannot express that — it parses no operators at all — and
   * it is deliberately left alone, because changing the plain arm's expression would change the
   * score of every query the platform has ever answered (see `prefix-query.ts`).
   *
   * WHY THIS IS STILL SAFE GIVEN `to_tsquery`'s REPUTATION. `to_tsquery` is the function that
   * RAISES on malformed operator syntax, which is exactly why the plain arm refuses to use it.
   * It is used here because the caller is not a user: `prefix-query.ts` removes every character
   * `tsquery` gives meaning to before this statement ever sees the string, so the only operators
   * present are the ones that builder put there, and A TOKEN THAT SANITIZED TO NOTHING IS
   * DROPPED, so a bare `:*` cannot be produced. The text is a BOUND PARAMETER — never
   * concatenated — which is what keeps this from being an injection surface as well.
   * `SearchService` additionally wraps the call as best-effort, so even an unforeseen syntax
   * error costs the extra arm rather than the search.
   *
   * WHY THE GIN INDEX IS STILL USED. `to_tsquery('simple', $1)` is IMMUTABLE in the operative
   * sense — the configuration is a literal, the text is a bound parameter — so the expression is
   * evaluated once for the statement instead of once per row, which is the same shape
   * `identifierCandidates` below already relies on for its `phraseto_tsquery` disjunction. The
   * `@@` predicate is the same operator against the same column, so the plan is a Bitmap Index
   * Scan on `SearchDocument_searchVector_idx`, not a sequential scan with a per-row parse.
   *
   * THE SCORE IS DISCOUNTED, ONCE, HERE. `ts_rank_cd` is computed against the PREFIX expression
   * and then multiplied by `PREFIX_MATCH_SCORE_FACTOR`, because a row reached by expanding the
   * last token carries less evidence than a row the plain arm matched exactly. The discount is
   * applied at the arm boundary rather than after the merge so that `mergeLexicalArms`'s MAX
   * still does the right thing for a row both arms found — and this is a whole-value
   * multiplication of an already-saturated rank, never a second scoring formula.
   *
   * NOT AN AUTHORIZATION BOUNDARY, exactly like the other three retrieval paths: it returns
   * candidates, applies the tenant predicate redundantly, and every row is re-read from its
   * authoritative table and re-authorized before it can reach a caller.
   */
  async prefixCandidates(
    tsQueryText: string,
    tenantId: string | null,
    sourceType?: SearchSourceType
  ): Promise<RetrievedCandidate[]> {
    // No expression, no statement: `prefix-query.ts` returns `null` for every query that must not
    // expand, and the service passes that through as "nothing to add" rather than a marker string.
    if (!tsQueryText) return [];

    const rows = await this.prisma.$queryRaw<LexicalRow[]>(Prisma.sql`
      SELECT d."sourceType" AS "sourceType",
             d."sourceKey"  AS "sourceKey",
             d."sourceId"   AS "sourceId",
             d."tenantId"   AS "tenantId",
             ts_rank_cd(d."searchVector", to_tsquery('simple', ${tsQueryText})) AS rank
      FROM "SearchDocument" d
      WHERE d."searchVector" @@ to_tsquery('simple', ${tsQueryText})
        AND ${this.tenantPredicate(tenantId)}
        ${this.sourcePredicate(sourceType)}
      ORDER BY rank DESC, d."sourceId" ASC
      LIMIT ${LEXICAL_CANDIDATE_LIMIT}
    `);

    return rows.map((row) => ({
      sourceType: row.sourceType,
      sourceKey: row.sourceKey,
      sourceId: row.sourceId,
      tenantId: row.tenantId,
      score: saturateLexicalRank(Number(row.rank)) * PREFIX_MATCH_SCORE_FACTOR,
    }));
  }

  /**
   * IDENTIFIER arm: an EXACT, in-order, ADJACENT token-phrase match on the same GIN index.
   *
   * `phraseto_tsquery`, not `plainto_tsquery`: the point is that the code's tokens must appear
   * TOGETHER and IN ORDER, which is what makes `E-1042` different from a document that merely
   * contains an `e` somewhere and a `1042` somewhere else. `phraseto_tsquery` also cannot fail on any
   * input — like `plainto_tsquery` and unlike `to_tsquery`, it parses no operator syntax — so a
   * caller cannot 500 the endpoint with a query string.
   *
   * WHERE THE PHRASES COME FROM. `query-identifiers.ts` extracts them from the RAW query, canonicalises
   * them against the established HR code and ticket tracking-number contracts, and normalizes each one
   * with the SAME `normalizeSearchText` the index used. This statement therefore receives `e 1042` for
   * `E-1042` — the exact tokens `to_tsvector('simple', ...)` stored — and never a raw user string. The
   * phrases are still PARAMETERS, not concatenated text.
   *
   * THE SCORE IS `IDENTIFIER_MATCH_SCORE`, NOT `ts_rank_cd`. See that constant: cover density falls as
   * a document grows, so it cannot express "the code the caller typed is in this row". The statement
   * still ORDERS by `ts_rank_cd` internally, so WHEN more rows match than the candidate budget allows,
   * the ones that fit are chosen by evidence rather than by row order — then a stable `sourceId`
   * tiebreak keeps the set deterministic.
   *
   * NOT AN AUTHORIZATION BOUNDARY, exactly like the two arms above: it returns candidates, the tenant
   * predicate is applied redundantly, and every row is re-read from its authoritative table before it
   * can reach a caller.
   */
  async identifierCandidates(
    phrases: readonly string[],
    tenantId: string | null,
    sourceType?: SearchSourceType
  ): Promise<RetrievedCandidate[]> {
    if (phrases.length === 0) return [];

    // One OR-ed branch per identifier, built from `Prisma.sql` fragments so the values stay bound
    // parameters. `||` is tsquery's OR, and the alternative — one statement per identifier — would be
    // N round trips for a single query string. The expression is wrapped in a SCALAR SUBQUERY rather
    // than used as a FROM-list function call: `(phraseto_tsquery(...) || phraseto_tsquery(...))` is
    // not valid in a FROM list, and the subquery keeps ONE spelling for the one-identifier and
    // many-identifier cases. MEASURED (`EXPLAIN`, this cluster): the planner still resolves it to a
    // Bitmap Index Scan on `SearchDocument_searchVector_idx`, so the GIN index is not lost.
    const combined = Prisma.join(
      phrases.map((phrase) => Prisma.sql`phraseto_tsquery('simple', ${phrase})`),
      ' || '
    );

    const rows = await this.prisma.$queryRaw<LexicalRow[]>(Prisma.sql`
      SELECT d."sourceType" AS "sourceType",
             d."sourceKey"  AS "sourceKey",
             d."sourceId"   AS "sourceId",
             d."tenantId"   AS "tenantId",
             ts_rank_cd(d."searchVector", q.query) AS rank
      FROM "SearchDocument" d,
           (SELECT ${combined} AS query) AS q
      WHERE d."searchVector" @@ q.query
        AND ${this.tenantPredicate(tenantId)}
        ${this.sourcePredicate(sourceType)}
      ORDER BY rank DESC, d."sourceId" ASC
      LIMIT ${LEXICAL_CANDIDATE_LIMIT}
    `);

    return rows.map((row) => ({
      sourceType: row.sourceType,
      sourceKey: row.sourceKey,
      sourceId: row.sourceId,
      tenantId: row.tenantId,
      score: IDENTIFIER_MATCH_SCORE,
    }));
  }

  /**
   * SEMANTIC arm: HNSW nearest neighbours by cosine distance.
   *
   * `<=>` is pgvector's cosine-distance operator and it MUST match the operator class
   * the index was built with (`vector_cosine_ops`); `<->` here would silently fall
   * back to a sequential scan.
   *
   * `WHERE "embedding" IS NOT NULL` is not merely an optimization — with no embedding
   * credential configured every row has a NULL embedding, and a NULL would otherwise
   * sort as an unknown distance rather than being excluded.
   *
   * The vector is passed as a PARAMETER and cast, never interpolated into the
   * statement text: 1536 numbers concatenated into SQL would be both an injection
   * surface and a plan-cache catastrophe. The width is asserted before the call.
   */
  async semanticCandidates(
    embedding: readonly number[],
    tenantId: string | null,
    sourceType?: SearchSourceType
  ): Promise<RetrievedCandidate[]> {
    if (embedding.length !== EMBEDDING_DIMENSIONS) {
      // Defence in depth: SearchService checks this too. A wrong-width vector must
      // never reach Postgres, where it would surface as an opaque type error rather
      // than a clear application-level refusal.
      throw new Error(
        `Embedding width ${embedding.length} does not match the ${EMBEDDING_DIMENSIONS}-dimension column`
      );
    }

    const literal = `[${embedding.join(',')}]`;

    const rows = await this.prisma.$queryRaw<SemanticRow[]>(Prisma.sql`
      SELECT d."sourceType" AS "sourceType",
             d."sourceKey"  AS "sourceKey",
             d."sourceId"   AS "sourceId",
             d."tenantId"   AS "tenantId",
             (d."embedding" <=> ${literal}::vector) AS distance
      FROM "SearchDocument" d
      WHERE d."embedding" IS NOT NULL
        AND ${this.tenantPredicate(tenantId)}
        ${this.sourcePredicate(sourceType)}
      ORDER BY d."embedding" <=> ${literal}::vector
      LIMIT ${SEMANTIC_CANDIDATE_LIMIT}
    `);

    return rows.map((row) => ({
      sourceType: row.sourceType,
      sourceKey: row.sourceKey,
      sourceId: row.sourceId,
      tenantId: row.tenantId,
      score: cosineDistanceToSimilarity(Number(row.distance)),
    }));
  }
}
