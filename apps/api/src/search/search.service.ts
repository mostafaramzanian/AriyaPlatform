import { ForbiddenException, Inject, Injectable, Logger } from '@nestjs/common';
import type { SearchSourceType } from '../generated/core-client';
import { RequestContextService } from '../common/request-context.service';
import { PermissionSource } from '../platform/auth/permission-source.contract';
import { Permissions } from '../auth/rbac/constants/permissions';
import { AI_GATEWAY, type AIGatewayContract } from '../platform/ai/ai-gateway.contract';
import { SearchRepository } from './search.repository';
import { SearchAuthorizer } from './search-authorizer.service';
import { normalizeForQuery } from './persian-normalize';
import { buildPrefixQuery } from './prefix-query';
import { extractQueryIdentifiers, type QueryIdentifier } from './query-identifiers';
import {
  identifierNamespaces,
  isIdentifierConstrained,
  type SearchNamespace,
} from './identifier-domains';
import { buildBestSnippet } from './search-snippet';
import {
  candidateKey,
  candidateMergeKey,
  hybridScore,
  mergeCandidates,
  mergeLexicalArms,
  weightCandidate,
  type RetrievedCandidate,
} from './search-ranking';
import {
  composeDistinctSubjects,
  platformIdentityRepresentation,
  collapseAggregatedEntries,
  type ComposableResult,
} from './search-composition';
import {
  DEFAULT_SEARCH_LIMIT,
  EMBEDDING_DIMENSIONS,
  EXTERNAL_SEARCH_SOURCE_TYPE,
  MAX_MERGED_CANDIDATES,
  MAX_SEARCH_LIMIT,
  MIN_QUERY_LENGTH,
  MIN_SEMANTIC_RESULT_SIMILARITY,
  SEARCH_MODE,
  type PlatformSearchSourceType,
  type SearchMode,
} from './search.constants';
import { externalCandidateKey } from '../platform/search-source/search-source.contract';
import { SearchSourceService } from '../platform/search-source/search-source.service';
import {
  INTENT_RESOLVER,
  type IntentResolverContract,
  type IntentSuggestionDto,
} from './intent/intent.types';
import type { SearchQueryDto } from './dto/search-query.dto';
import type { SearchResponseDto, SearchResultDto, SearchScope } from './search.types';

/**
 * Phase 49J: Global Search orchestration.
 *
 * THE ORDER OF THE PIPELINE IS THE DESIGN, and every step is here for a reason that
 * would be violated by reordering it:
 *
 *   1. NORMALIZE      — the same function the indexer used, so the query and the index
 *                       cannot disagree about what a word is.
 *   2. LEXICAL ARM    — always runs. It is the only arm that works with no credential. It has THREE
 *                       retrieval paths, merged into one arm by `mergeLexicalArms`: the plain token
 *                       match (`plainto_tsquery`, which ANDs every token); an EXACT identifier
 *                       phrase match — only when the query names a code in one of the established
 *                       formats — which exists because the first cannot express "find this code
 *                       even though I described it in words" (`query-identifiers.ts`); and —
 *                       PHASE SEARCH-14 — a PREFIX match on the query's final token, which exists
 *                       because "the user is still typing" is a real state the first cannot express
 *                       either (`prefix-query.ts`). All three are lexical evidence, all three report
 *                       `matchedBy.lexical`, and none is an authorization boundary.
 *   2b. IDENTIFIER CONSTRAINT — a code the query names is a HARD CONSTRAINT on the namespace that
 *                       carries it, and on nothing else: inside that namespace only the identifier
 *                       path's rows survive (`applyIdentifierConstraint`), so a recognised code that
 *                       exists nowhere yields silence there instead of somebody else's records. Both
 *                       retrieval arms pass through it, which is what keeps `matchedBy` honest. See
 *                       `identifier-domains.ts`.
 *   3. EMBED THE QUERY— ONE call, wrapped, and a failure DEGRADES rather than fails.
 *   4. SEMANTIC ARM   — only if step 3 produced a vector of the right width.
 *   5. MERGE + RANK   — pure functions, then truncate to MAX_MERGED_CANDIDATES. TWO
 *                       source-level gates run HERE, before the merge, because both are
 *                       properties of a SOURCE and not of a row: the platform's
 *                       SOURCE-AVAILABILITY gate (PHASE SEARCH-ENTITLEMENT) — a
 *                       registered external source the TENANCY is not entitled to is
 *                       excluded through the same `null` the merge already uses for an
 *                       unregistered one — and the source's OWN QUERY-RELEVANCE
 *                       decision (PHASE HR-SEARCH-5), which is excluded through that
 *                       same `null`. Either gate prevents the source's candidates from
 *                       consuming a page slot, a candidate budget or an adapter call,
 *                       and the relevance gate is asked BEFORE authorization on
 *                       purpose: a source that has refused a query must not be able to
 *                       learn from an authorization call that rows about it exist.
 *   6. AUTHORIZE      — the security boundary. Runs AFTER retrieval, on a BOUNDED set,
 *                       because retrieval cannot express these rules. Platform
 *                       candidates go to `SearchAuthorizer` (Core re-read);
 *                       `EXTERNAL` candidates go to their OWNING source's adapter
 *                       through `SearchSourceService`, in one batched call per
 *                       source. Neither side trusts the index.
 *   7. IDENTIFY       — PHASE HR-SEARCH-5, and it runs AFTER step 6, never before: a
 *                       source is asked for the deduplication identity ONLY of the ids
 *                       it JUST AUTHORIZED, so an identity can never describe a row the
 *                       actor may not see, and a source cannot report on a row it
 *                       refused.
 *   8. COMPOSE        — collapse the cards for one subject into ONE card, and do it
 *                       BEFORE anything countable. Deduplication after paging returns
 *                       short pages; after counting it advertises `hasMore` for a card
 *                       that cannot be shown. The composed set is therefore the set
 *                       `count`, `hasMore`, `sourceCounts` and the page all agree on.
 *                       Nothing here merges FIELDS or ranks anything: see
 *                       `search-composition.ts`, which is deliberately not part of
 *                       `search-ranking.ts`.
 *   9. SNIPPET        — from the AUTHORITATIVE row returned by step 6, never from the
 *                       projection, so a snippet cannot be stale and unauthorized text
 *                       is never read.
 *  10. PAGE           — slice the authorized, composed, re-sorted list.
 *
 * WHY AUTHORIZATION IS LAST AND NOT A QUERY PREDICATE: the rules span eight tables and
 * include `ConversationMember` membership, ticket participation, survey publication
 * state and RBAC permissions. Expressing them in the retrieval SQL would mean joining
 * every business table into the ranking query — and would still be a second
 * implementation of rules that already exist in five services, free to drift from them.
 */
@Injectable()
export class SearchService {
  private readonly logger = new Logger(SearchService.name);

  constructor(
    private readonly repository: SearchRepository,
    private readonly authorizer: SearchAuthorizer,
    // The platform's permission PORT rather than `PermissionService` (Phase HR-SEARCH-1):
    // the port is the seam `RolesGuard` and the Commerce search source both already ask, so
    // this search's two context flags and the authority set it hands to an external source
    // are resolved the SAME way, at the trust level the token actually carries (its `perm`
    // claim at asymmetric trust, Core's cached catalogue otherwise).
    private readonly permissions: PermissionSource,
    // The platform AI GATEWAY contract (§19), not `AIConfigService` and never a
    // provider class: search states "embed this query" and cannot see which provider
    // runs, where a credential is stored, or what the endpoint is. The same seam the
    // eventual Reporting module will use.
    @Inject(AI_GATEWAY) private readonly ai: AIGatewayContract,
    private readonly searchSources: SearchSourceService,
    // PHASE SEARCH-14: the P-INTENT resolver, through its CONTRACT TOKEN rather than the concrete
    // class. Intent discovery is a separate capability from retrieval (see `intent.types.ts`) and
    // this is the only place the two meet: this service owns `SearchResponseDto.intents` because it
    // owns the response, and it asks the resolver per query. Depending on the token keeps the
    // catalogue, the entitlement port and the RBAC port out of this class's dependency graph.
    @Inject(INTENT_RESOLVER) private readonly intentResolver: IntentResolverContract
  ) {}

  /**
   * Resolves the caller's scope from the AUTHENTICATED REQUEST ONLY.
   *
   * `userId` is asserted against `RequestContextService`, `tenantId` is read from it, and
   * the actor's EFFECTIVE PERMISSIONS are resolved through the platform's `PermissionSource`
   * port — the seam `RolesGuard` itself asks for `@Roles(...)`, so a search and the route it
   * authorizes cannot disagree about what the caller holds.
   *
   * ONE RESOLUTION, THREE ANSWERS (Phase HR-SEARCH-1). The list is fetched once and the two
   * context flags are DERIVED from it — which is exactly what the two `userHasPermission`
   * calls did, since that method answers `getUserPermissions(userId).includes(name)`. The
   * same list is then carried into `SearchSourceActorContext`, so an external source is never
   * told a different authority set than the one this search was scoped by. Nothing here can
   * be influenced by a query parameter, a header or a body — which is why `SearchQueryDto`
   * has no `tenantId`, `userId` or `asUser` field.
   */
  private async scope(userId: string): Promise<SearchScope> {
    const context = RequestContextService.get();

    if (!userId || !context?.userId || context.userId !== userId) {
      // Mirrors SupportService/SurveysService: the subject is never trusted from an
      // argument, so no code path can search as another user.
      throw new ForbiddenException('Search context is required');
    }

    const permissions = await this.permissions.getEffectivePermissions(userId, null);

    return {
      userId,
      tenantId: context.tenantId ?? null,
      isSupportAgent: permissions.includes(Permissions.ADMIN_SUPPORT_MANAGE),
      isSurveyManager: permissions.includes(Permissions.ADMIN_SURVEYS_MANAGE),
      permissions,
    };
  }

  /** Capped, never rejected — matching DirectoryService and SupportService. */
  private clampLimit(limit?: number): number {
    return Math.min(Math.max(limit ?? DEFAULT_SEARCH_LIMIT, 1), MAX_SEARCH_LIMIT);
  }

  /**
   * The one public entry point.
   *
   * Returns an EMPTY, well-formed response rather than throwing when the normalized
   * query is too short. A query of pure punctuation or ZWNJ normalizes to nothing
   * however long it looked, and a 400 for "…" would be a worse experience than an
   * empty result — the DTO's `MinLength` already rejects genuinely absent input.
   */
  async search(userId: string, query: SearchQueryDto): Promise<SearchResponseDto> {
    const scope = await this.scope(userId);
    const normalizedQuery = normalizeForQuery(query.q);
    const limit = this.clampLimit(query.limit);
    const offset = query.offset ?? 0;
    const sourceType = query.sourceType as SearchSourceType | undefined;

    if (normalizedQuery.length < MIN_QUERY_LENGTH) {
      return this.empty(query.q, normalizedQuery, SEARCH_MODE.LEXICAL, false);
    }

    // ---- Arm 1: lexical. Always runs. -------------------------------------------
    // The extracts are taken from `query.q` — the RAW text — because an identifier's BOUNDARIES are
    // what make it an identifier and normalization folds them into token separators. See
    // `query-identifiers.ts`; the phrases it produces are normalized by the same pipeline the index
    // used, which is what keeps the two sides agreeing about what the code's tokens are.
    const identifiers = extractQueryIdentifiers(query.q);

    // ---- Arm 1c: the IDENTIFIER CONSTRAINT. -------------------------------------
    // A recognised code is not just a hint any more (Phase IDENTIFIER-HARDENING): it decides which
    // rows of the namespace that CARRIES it may be returned at all. `constraint` is empty for every
    // query that names no code, and for a query that does name one it lists only the namespaces that
    // DECLARED that format — so `hr-code` constrains the HR leave projection and leaves every other
    // source's hybrid behaviour untouched. See `identifier-domains.ts` for why the rule exists and
    // what it cost before it did.
    const constraint = this.identifierConstraint(identifiers);

    // ---- Arm 1: lexical (two retrieval paths, ONE arm). --------------------------
    const lexicalHits = await this.repository.lexicalCandidates(
      normalizedQuery,
      scope.tenantId,
      sourceType
    );
    const identifierHits = await this.identifierCandidates(identifiers, scope.tenantId, sourceType);

    // ---- Arm 1d: the PREFIX arm. ------------------------------------------------
    // PHASE SEARCH-14. `plainto_tsquery` matches LEXEMES, so it can never find «مرخصی» from «مر» —
    // which is why the panel used to show nothing until the word was finished. This arm asks the
    // SAME index a weaker question (expanding the query's FINAL token only) and is merged below by
    // the same MAX rule as the identifier path, so it can only ADD rows or RAISE a row's score. It
    // is best-effort for exactly the reasons the identifier arm is: a statement failure costs the
    // extra matches, never the search.
    const prefixHits = await this.prefixCandidates(normalizedQuery, scope.tenantId, sourceType);

    // ALL THREE LEXICAL PATHS pass through the constraint, and the ORDER here is what keeps `matchedBy` truthful:
    // filtering the arms BEFORE the merge keeps a verified row's semantic score (so the hybrid score
    // is the one the formula always produced) while removing every unverified row in a constrained
    // namespace — including the ones the vector arm liked.
    const lexical = this.applyIdentifierConstraint(
      mergeLexicalArms(lexicalHits, identifierHits, prefixHits),
      constraint,
      identifierHits
    );

    // ---- Arm 2: semantic. Best-effort. ------------------------------------------
    const embedding = await this.embedQuery(normalizedQuery);
    const mode: SearchMode = embedding ? SEARCH_MODE.HYBRID : SEARCH_MODE.LEXICAL;
    const degraded = embedding === null;


    let semantic: RetrievedCandidate[] = [];
    if (embedding) {
      try {
        semantic = await this.repository.semanticCandidates(embedding, scope.tenantId, sourceType);
      } catch (error) {
        // A vector-store failure must not take the lexical results down with it. The
        // response reports LEXICAL/degraded, which is then accurate.
        this.logger.error(
          `Semantic retrieval failed - serving lexical results only: ${
            error instanceof Error ? error.message : 'unknown error'
          }`
        );
        return {
          ...(await this.assemble(
            query.q,
            normalizedQuery,
            scope,
            lexical,
            [],
            SEARCH_MODE.LEXICAL,
            true,
            limit,
            offset
          )),
          // PHASE SEARCH-14 — RELEASE SCOPE: this field is no longer served empty. The P-INTENT
          // resolver is wired, and intent discovery runs even in the DEGRADED branch — the correct
          // placement rather than a convenience, because suggestions come from the catalogue and
          // not from indexed rows, so a semantic failure has no bearing on whether the panel can
          // offer a capability.
          //
          // `queryEmbedding` is passed because the resolver accepts it (the semantic arm that would
          // use it does not exist yet — see `intent-matching.ts`), and `resolveIntents` degrades to
          // `[]` on its own, so this branch cannot be taken down by a second failure.
          intents: await this.resolveIntents(scope.userId, normalizedQuery, embedding),
        };
      }

      // ---- Arm 2b: the ADMISSION FLOOR. -----------------------------------------
      // A nearest-neighbour index always has an answer, so "the vector arm returned
      // something" is not evidence that anything relevant exists. Candidates whose
      // similarity is below `MIN_SEMANTIC_RESULT_SIMILARITY` are dropped HERE, at the arm
      // boundary — which is what keeps the floor away from the lexical side: a row the
      // lexical arm also found arrives through `lexical` above and keeps its place, and an
      // exact identifier or document number is never affected by a similarity it does not
      // need. The consequence for the user is the honest one: a query nothing resembles
      // produces an empty panel instead of a list of its closest strangers.
      //
      // NOT APPLIED PER SOURCE: one source failing the floor must not suppress another
      // source's healthy results, so the filter is a property of the CANDIDATE.
      //
      // THE FLOOR IS NOT THE IDENTIFIER'S TOOL, AND THE IDENTIFIER IS NOT THE FLOOR'S. A query that
      // NAMES A CODE is answered by `applyIdentifierConstraint` immediately below, which is a rule
      // about OWNERSHIP rather than about similarity: the neighbours of «E-9999 مرخصی استحقاقی»
      // score well above this floor precisely because they are about leave, and no threshold can tell
      // "another employee's leave request" from "a paraphrase of this one". Lowering the floor,
      // raising it, or turning semantic retrieval off globally would all be wrong answers to that
      // defect; the value stays exactly as calibrated.
      const admitted = semantic.filter(
        (candidate) => candidate.score >= MIN_SEMANTIC_RESULT_SIMILARITY
      );

      if (admitted.length !== semantic.length) {
        this.logger.debug(
          `Semantic arm admitted ${admitted.length} of ${semantic.length} neighbours (floor ${MIN_SEMANTIC_RESULT_SIMILARITY})`
        );
      }

      semantic = this.applyIdentifierConstraint(admitted, constraint, identifierHits);
    }

    return {
      ...(await this.assemble(
        query.q,
        normalizedQuery,
        scope,
        lexical,
        semantic,
        mode,
        degraded,
        limit,
        offset
      )),
      // PHASE SEARCH-14 — RELEASE SCOPE: this field is no longer served empty. `queryEmbedding` is
      // the value the semantic arm produced, or `null` when the provider was unavailable; the
      // resolver accepts it and does not depend on it (`intent-matching.ts` says why), and it
      // degrades to `[]` internally, so intent discovery cannot fail this response.
      intents: await this.resolveIntents(scope.userId, normalizedQuery, embedding),
    };
  }

  /**
   * Arm 1d: the PREFIX arm, degraded to `[]` when it cannot run.
   *
   * NEVER THROWS, for the same reason the identifier arm does not: this is an ADDITION to a plain
   * token match that already works, so a statement failure, a planner error or an unforeseen
   * character in the generated expression must leave the search working. It is also NOT reported as
   * `degraded` — `degraded` is about the semantic arm and the provider facts behind it, and a
   * missing expansion is only a missing extra.
   *
   * NO PREFIX, NO QUERY: `buildPrefixQuery` returns `null` for a query whose final token is too
   * short to expand (or empty, or entirely punctuation), and this method then costs neither a
   * statement nor a candidate slot. The expression it builds is passed as ONE bound parameter —
   * never interpolated — which is what keeps the one place in the platform that writes a tsquery
   * operator by hand from being an injection surface (`prefix-query.ts` documents the sanitizer).
   */
  private async prefixCandidates(
    normalizedQuery: string,
    tenantId: string | null,
    sourceType?: SearchSourceType
  ): Promise<RetrievedCandidate[]> {
    const prefix = buildPrefixQuery(normalizedQuery);
    if (prefix === null) return [];

    try {
      return await this.repository.prefixCandidates(prefix.text, tenantId, sourceType);
    } catch (error) {
      this.logger.debug(
        `Prefix retrieval failed - serving the exact arms only: ${
          error instanceof Error ? error.message : 'unknown error'
        }`
      );
      return [];
    }
  }

  /**
   * PHASE SEARCH-14: intent suggestions for this query, and the LAST word on them.
   *
   * BEST-EFFORT AND BOUNDED. The resolver already degrades internally, and this second `catch` is
   * the boundary's own guarantee: whatever happens inside, a search request returns a search
   * response. Bounded in the only sense that matters here — `IntentResolverService` caps the number
   * of suggestions and asks availability at most once per candidate, so this costs no unbounded
   * work per keystroke.
   *
   * `userId` COMES FROM THE RESOLVED SCOPE, never from the query: it is the subject
   * `SearchService.scope` asserted against the authenticated request, so the suggestions are always
   * the ones THAT caller may reach.
   */
  private async resolveIntents(
    userId: string,
    normalizedQuery: string,
    queryEmbedding: readonly number[] | null
  ): Promise<IntentSuggestionDto[]> {
    try {
      return await this.intentResolver.resolve({ userId, normalizedQuery, queryEmbedding });
    } catch (error) {
      this.logger.warn(
        `Intent resolution failed - serving results without suggestions: ${
          error instanceof Error ? error.message : 'unknown error'
        }`
      );
      return [];
    }
  }

  /**
   * Arm 1b: the EXACT-IDENTIFIER arm, degraded to `[]` when it cannot run.
   *
   * NEVER THROWS. Like the semantic arm, this is an ADDITION to a lexical arm that already works: a
   * statement failure, a planner error or a timeout must leave the plain token match serving the
   * query, because a search that returns the descriptive matches is still a working search. The
   * response is not marked `degraded` for this — `degraded` is about the SEMANTIC arm (and the
   * provider/credential facts behind it), while a missing identifier path is only a missing extra.
   *
   * NO IDENTIFIER, NO QUERY: `[]` in, `[]` out, so a query with no recognised code costs neither a
   * statement nor a candidate slot.
   */
  private async identifierCandidates(
    identifiers: readonly QueryIdentifier[],
    tenantId: string | null,
    sourceType?: SearchSourceType
  ): Promise<RetrievedCandidate[]> {
    if (identifiers.length === 0) return [];

    try {
      return await this.repository.identifierCandidates(
        identifiers.map((identifier) => identifier.normalizedPhrase),
        tenantId,
        sourceType
      );
    } catch (error) {
      this.logger.warn(
        `Identifier retrieval failed - the token arm still serves this query, and the ` +
          `identifier-constrained sources are suppressed rather than served by similarity: ${
            error instanceof Error ? error.message : 'unknown error'
          }`
      );
      return [];
    }
  }

  /**
   * The namespaces this query's identifiers own, or `[]` when it names no code.
   *
   * TWO INPUTS, ONE RULE. The formats come from the extractor; the EXTERNAL half of each format's
   * namespace comes from the sources that declared it in their own validated descriptor
   * (`SearchSourceService.identifierSourceKeys`), and the PLATFORM half from
   * `PLATFORM_IDENTIFIER_NAMESPACES`. Neither is a business assumption made here: this method knows
   * that `hr-code` has an owner, not that the owner is HR.
   *
   * CALLED ONCE PER SEARCH, and it costs one pass over the registry's in-memory descriptors — no
   * statement, no adapter, no per-candidate work. A query with no code short-circuits before the
   * registry is touched at all.
   */
  private identifierConstraint(
    identifiers: readonly QueryIdentifier[]
  ): readonly SearchNamespace[] {
    if (identifiers.length === 0) return [];

    return identifierNamespaces(
      identifiers.map((identifier) => identifier.format),
      (format) => this.searchSources.identifierSourceKeys(format)
    );
  }

  /**
   * Drops every candidate in a constrained namespace that the IDENTIFIER ARM did not return.
   *
   * WHAT THIS IS, PRECISELY. Not "less semantic search": a rule about which rows a recognised code
   * speaks for. The identifier arm is the authoritative answer to "which rows of the HR projection
   * carry `E-1042`", so inside that namespace it is the ONLY admissible evidence. A row it did not
   * return is a row about somebody else, whatever its cosine similarity says; a row it DID return
   * keeps every score it earned (including a semantic one), because it survives this filter.
   *
   * IT CANNOT WIDEN ANYTHING. The filter only removes: the set it returns is a subset of the set it
   * was given, so no candidate arrives that retrieval had not already produced, and the source
   * availability gate and the source's own authorization still run afterwards on exactly these rows.
   *
   * FAIL-CLOSED ON A FAILED ARM. `verified` is empty when the identifier statement failed, so a
   * constrained namespace resolves to NO candidates rather than to its nearest neighbours. The warning
   * is logged by `identifierCandidates`; the response is not relabelled, because `degraded` is the
   * SEMANTIC arm's contract and this remains a working (lexical) search for every other namespace.
   */
  private applyIdentifierConstraint(
    candidates: readonly RetrievedCandidate[],
    namespaces: readonly SearchNamespace[],
    verified: readonly RetrievedCandidate[]
  ): RetrievedCandidate[] {
    if (namespaces.length === 0 || candidates.length === 0) return [...candidates];

    const verifiedKeys = new Set(verified.map((candidate) => candidateMergeKey(candidate)));
    const kept = candidates.filter(
      (candidate) =>
        verifiedKeys.has(candidateMergeKey(candidate)) ||
        !isIdentifierConstrained(candidate, namespaces)
    );

    if (kept.length !== candidates.length) {
      // Namespace identities only: no tenant, no query text, no candidate ids — an operator reads
      // "how much the constraint removed and from where", which is all this line is for.
      this.logger.debug(
        `Identifier constraint suppressed ${candidates.length - kept.length} candidate(s) outside ` +
          `the named code in ${namespaces
            .map((namespace) => `${namespace.sourceType}:${namespace.sourceKey}`)
            .join(', ')}`
      );
    }

    return kept;
  }

  /**
   * Embeds the query, or returns `null` when semantic retrieval is unavailable.
   *
   * ONE CALL PER SEARCH, never one per candidate — the query is embedded, the documents
   * were embedded at index time.
   *
   * A MISSING CREDENTIAL IS A DEGRADED MODE, NOT AN ERROR. With no `AIProviderConfig`
   * row and no `OPENAI_API_KEY`, the gateway rejects the execution; that is caught
   * here, the search continues lexically, and the client is told `degraded: true`
   * WITHOUT being told why. Provider identity, model name and credential state are
   * administrative facts guarded by `admin.ai.read`; leaking them through a search
   * response would make every authenticated user a reader of AI configuration.
   *
   * The width is asserted before use: a wrong-width vector cannot be compared against
   * the `vector(1536)` column at all, and truncating or padding it would silently
   * compare a different point in space.
   */
  private async embedQuery(normalizedQuery: string): Promise<number[] | null> {
    try {
      const result = await this.ai.embed(normalizedQuery, { moduleId: 'search' });
      const vector = result.output;

      if (!Array.isArray(vector) || vector.length !== EMBEDDING_DIMENSIONS) {
        this.logger.error(
          `Query embedding width ${
            Array.isArray(vector) ? vector.length : 'n/a'
          } does not match the ${EMBEDDING_DIMENSIONS}-dimension column - degrading to lexical`
        );
        return null;
      }

      return vector;
    } catch (error) {
      this.logger.warn(
        `Query embedding unavailable - serving lexical results: ${
          error instanceof Error ? error.message : 'unknown error'
        }`
      );
      return null;
    }
  }

  /** A well-formed empty response. Shape-identical to a populated one. */
  private empty(
    query: string,
    normalizedQuery: string,
    mode: SearchMode,
    degraded: boolean
  ): SearchResponseDto {
    return {
      query,
      normalizedQuery,
      results: [],
      count: 0,
      hasMore: false,
      mode,
      degraded,
      sourceCounts: {},
      // A query too short to retrieve cannot explain a capability either; the empty shape is
      // identical to a populated one, which is what lets the client render it unconditionally.
      intents: [],
    };
  }

  /**
   * Merge → truncate → AUTHORIZE → snippet → sort → page.
   *
   * TRUNCATION HAPPENS BEFORE AUTHORIZATION, and the order matters both ways: bounding
   * first keeps the authorization stage's cost bounded, and authorizing before paging is
   * what makes every returned row one the caller may actually see. Slicing first would
   * hand back a page whose size depended on how much the caller was not allowed to read.
   *
   * RETURNS EVERYTHING EXCEPT `intents`, and that is the point of the `Omit`: suggestions are not a
   * property of the RETRIEVAL result (they can exist with zero results), so `search()` owns that
   * field. Keeping it out of this signature makes it impossible for a future edit here to invent
   * suggestions that were never scored or authorised — and, in THIS release, `search()` serves the
   * field empty because the resolver that would fill it is not part of the release (see the note at
   * each assembly site).
   */
  private async assemble(
    query: string,
    normalizedQuery: string,
    scope: SearchScope,
    lexical: readonly RetrievedCandidate[],
    semantic: readonly RetrievedCandidate[],
    mode: SearchMode,
    degraded: boolean,
    limit: number,
    offset: number
  ): Promise<Omit<SearchResponseDto, 'intents'>> {
    // PHASE SEARCH-ENTITLEMENT: the sources THIS TENANCY may use, resolved ONCE per search —
    // one entitlement decision per registered source that DECLARED a requirement, and none at
    // all for the sources that declared none. Resolving it before the merge is what makes the
    // gate effective everywhere downstream for free: an unavailable source cannot occupy a page
    // slot, cannot consume `MAX_MERGED_CANDIDATES`, is never handed to its adapter for
    // authorization, and never appears in `sourceCounts`.
    //
    // The resolver returns `null` for a key that is unregistered OR unavailable, which is the
    // merge step's documented meaning of `null`: EXCLUDE the candidate. The two reasons an
    // `EXTERNAL` row must not surface — this runtime does not serve its source, and this tenancy
    // is not entitled to it — are therefore ONE code path rather than two that can disagree.
    const availableSources = await this.searchSources.availableSourceKeys();

    // PHASE HR-SEARCH-5: the sources whose OWN relevance policy refused this query.
    //
    // ASKED BEFORE THE MERGE, and folded into the SAME `null` the entitlement gate already produces, so
    // a refusal and an unavailability are one code path with one meaning — EXCLUDE the candidate. That is
    // what makes the refusal total: a suppressed source's candidates never occupy a `MAX_MERGED_CANDIDATES`
    // slot, are never authorized, and cannot reach `hasMore`, `count` or `sourceCounts`.
    //
    // ONE SYNCHRONOUS PASS over in-memory policies, so it costs no statement and no adapter call, and the
    // query text is never persisted anywhere by this step.
    const suppressedSources = this.searchSources.suppressIrrelevant(normalizedQuery);

    const externalWeights = (sourceKey: string) =>
      availableSources.has(sourceKey) && !suppressedSources.has(sourceKey)
        ? this.searchSources.weightMultiplier(sourceKey)
        : null;

    const merged = mergeCandidates(lexical, semantic, mode, externalWeights).slice(
      0,
      MAX_MERGED_CANDIDATES
    );

    if (merged.length === 0) {
      return this.empty(query, normalizedQuery, mode, degraded);
    }

    // Partition the candidates: the platform's own sources are re-read from Core
    // tables; EXTERNAL rows are authorized by their OWNING bounded context through
    // the search source contract. Two dispatches, both batched (one grouped query per
    // source type; one adapter call per source) — never one call per candidate.
    const platformCandidates: Array<{ sourceType: PlatformSearchSourceType; sourceId: string }> =
      [];
    const externalCandidates: Array<{ sourceKey: string; entityId: string }> = [];

    for (const candidate of merged) {
      if (candidate.sourceType === EXTERNAL_SEARCH_SOURCE_TYPE) {
        externalCandidates.push({ sourceKey: candidate.sourceKey, entityId: candidate.sourceId });
      } else {
        platformCandidates.push({ sourceType: candidate.sourceType, sourceId: candidate.sourceId });
      }
    }

    const actor = {
      userId: scope.userId,
      tenantId: scope.tenantId,
      // IDENTITY, NOT A DECISION: the actor's own authority set travels with the
      // request so a bounded context can evaluate its OWN permission rule without
      // importing Core's RBAC (`SearchSourceActorContext`).
      permissions: scope.permissions,
    };

    const [authorized, authorizedExternal] = await Promise.all([
      this.authorizer.authorize(scope, platformCandidates),
      this.searchSources.authorize(actor, externalCandidates),
    ]);

    // PHASE HR-SEARCH-5: the deduplication identities of what each source JUST AUTHORIZED.
    //
    // ASKED AFTER AUTHORIZATION, AND ONLY ABOUT THE AUTHORIZED IDS. `externalCandidates` is the candidate
    // list; the request is built from `authorizedExternal` below (`identify` filters to the ids the source
    // itself returned), so an identity can only ever be attached to a card the actor may read. Nothing here
    // can reveal that a hidden row exists: an unauthorized candidate simply has no entry in the map.
    //
    // ONE CALL PER SOURCE THAT CAN ANSWER, in parallel, and one round trip per source regardless of how
    // many of its rows matched. A source that cannot answer costs nothing and contributes nothing, so its
    // results behave exactly as they did before this phase.
    //
    // NEVER FATAL. `identify` swallows every failure per source and returns what it has; a broken identity
    // answer can cost a duplicate card, and can never hide a result or fail the search.
    const identities = await this.searchSources.identify(
      actor,
      externalCandidates.filter(
        (candidate) =>
          authorizedExternal.get(externalCandidateKey(candidate.sourceKey, candidate.entityId)) !=
          null
      )
    );

    // Re-scored from the authoritative answers and re-sorted, because authorization
    // may have dropped rows and because the source weight is applied here for the
    // last time.
    const entries: ComposableResult[] = [];
    for (const candidate of merged) {
      const isExternal = candidate.sourceType === EXTERNAL_SEARCH_SOURCE_TYPE;

      const source = isExternal
        ? authorizedExternal.get(externalCandidateKey(candidate.sourceKey, candidate.sourceId))
        : authorized.get(candidateKey(candidate.sourceType, candidate.sourceId));

      if (!source) continue; // Unauthorized, the source refused it, or the row is gone.

      const score = weightCandidate(
        hybridScore(candidate.lexicalScore, candidate.semanticScore, mode),
        candidate,
        externalWeights
      );

      // Defensive: the merge step already excluded unresolvable external candidates,
      // so this can only fire if a source was unregistered mid-search. Drop, never guess.
      if (score === null) continue;

      // The snippet comes from `snippetFields` — text read from the authoritative row
      // (platform) or returned by the source's own authorization answer (external),
      // AFTER that row passed its rule — never from `SearchDocument`, which stores no
      // raw text.
      const snippet = buildBestSnippet(source.snippetFields, normalizedQuery);

      // PHASE HR-SEARCH-5: the INTERNAL grouping key, attached to the COMPOSITION ENTRY and never to the
      // DTO. `SearchResultDto` has no such field, so the wire shape is byte-identical to before this phase
      // and there is no "strip it on the way out" step that a future response path could forget: identity
      // cannot leave the server because it never enters the object that gets serialized.
      //
      // DERIVED, NOT ASSERTED. A platform result takes the key the authorizer computed from the account it
      // just re-read; an external result takes the source's own answer for THIS id, and only because that id
      // was in the authorized set above. `null` means "not observable from here", which is also every
      // source that declined to answer — and a `null` card is never grouped.
      const identity = isExternal
        ? (identities.get(externalCandidateKey(candidate.sourceKey, candidate.sourceId)) ?? null)
        : 'resultIdentity' in source
          ? (source.resultIdentity ?? null)
          : null;

      // The identity an EXTERNAL source may state: the entity this row is a part of, when it indexed one
      // entity as several rows. Only the external answer can carry it (`AuthorizedSource`, the platform's
      // own re-read shape, has no such field and never will), so the union is narrowed here rather than
      // widened there.
      const aggregateEntityId = isExternal
        ? (source as { aggregateEntityId?: string }).aggregateEntityId
        : undefined;

      entries.push({
        result: {
          sourceType: candidate.sourceType,
          // Present ONLY on external results; platform results keep their byte-identical
          // wire shape (omitted, not `undefined` — see SearchResultDto).
          ...(isExternal ? { sourceKey: candidate.sourceKey } : {}),
          // THE AUTHORITATIVE ROW'S ID, WHICH IS WHAT THIS FIELD HAS ALWAYS MEANT. A source that indexed
          // one entity as several passages says which entity each passage is a part of, and the passage id
          // must never reach the client: `sourceId` is documented as the entity, and the card's href is
          // composed from the entity too, so the two can never disagree.
          sourceId: isExternal ? (aggregateEntityId ?? candidate.sourceId) : candidate.sourceId,
          title: source.title,
          snippet: snippet.text,
          highlights: snippet.highlights,
          score,
          matchedBy: {
            lexical: candidate.lexicalScore !== null,
            // Honest in degraded mode: false for every result, because no semantic arm ran.
            semantic: mode !== SEARCH_MODE.LEXICAL && candidate.semanticScore !== null,
          },
          timestamp: source.timestamp,
          navigation: source.navigation,
        },
        identity,
        // The declared representative role, read from the registry's validated descriptor. `null` for the
        // platform's own sources — the registry holds no descriptor for them — and for any external source
        // that declared none, which means "no opinion" and never wins a tie.
        representation: isExternal
          ? this.searchSources.identityRepresentation(candidate.sourceKey)
          : platformIdentityRepresentation(candidate.sourceType),
        // The entity this result is a part of, when its source indexed several rows for it. `undefined`
        // for every source that does not chunk, which is why their behaviour is unchanged.
        aggregateEntityId,
      });
    }

    // Sorted ONCE, on the COMPOSITION ENTRIES, so the winner selection and the page order are the same
    // order and no second sort can disagree with the first.
    entries.sort(
      (a, b) =>
        b.result.score - a.result.score || a.result.sourceId.localeCompare(b.result.sourceId)
    );

    // PHASE SEARCH-CORRESPONDENCE-2: PASSAGE AGGREGATION, and it runs HERE for the same reason composition
    // does — after authorization, before every number the caller can see.
    //
    // ONE INDEXED ENTITY MUST PRESENT ONE CARD. A source that stores an entity as several rows (a letter
    // long enough to need several passages) would otherwise return the SAME letter several times, inflate
    // `count` and `sourceCounts`, and let content length shift `hasMore` and paging. The surviving card is
    // the highest-scoring passage, because the array is already sorted by score.
    //
    // NOTHING MOVES FOR SOURCES THAT DO NOT CHUNK: an entry that states no aggregate id is passed through
    // verbatim, so every existing source's results, order and counts are exactly what they were.
    const aggregated = collapseAggregatedEntries(entries);

    if (aggregated.removed > 0) {
      // A COUNT ONLY. Which entity collapsed is a fact about one caller's authorized results and is not
      // logged, for the same reason composition logs no subjects.
      this.logger.debug(
        `Passage aggregation merged ${aggregated.removed} extra row(s) of already-authorized entities`
      );
    }

    // PHASE HR-SEARCH-5: RESULT COMPOSITION, and it runs HERE — after authorization, before every number
    // the caller can see. `count`, `hasMore`, `sourceCounts` and the page are all derived from the composed
    // set below, which is the only placement that keeps the response self-consistent: deduplicating after
    // paging would return short pages, and deduplicating after counting would advertise `hasMore` for a card
    // that can never be shown.
    //
    // NO NEW OVERFETCH IS INTRODUCED, AND THE PAGE'S SHORTFALL IS BOUNDED. A group is collapsed only when it
    // has at least two members, so at most HALF of the authorized results can be removed; with
    // `MAX_MERGED_CANDIDATES` (150) at least twice `MAX_SEARCH_LIMIT` (50), a full page remains available
    // whenever the merged window was full. When the merged window was NOT full, the page would have been
    // short for a reason that has nothing to do with this stage. The one visible consequence is the honest
    // one: a page may be shorter by the number of duplicate CARDS that were merged, and never contains a
    // result twice.
    //
    // IT CANNOT ADD, REVEAL OR RE-AUTHORIZE ANYTHING. It is given only already-authorized results and only
    // removes; every surviving card is one source's own authorized result, verbatim, with its own fields.
    const composition = composeDistinctSubjects(aggregated.results);

    if (composition.removed > 0 || composition.ambiguousGroups > 0) {
      // Counts only, and never the query text or the subjects: composition is the one place where two
      // people could be merged by mistake, so the numbers are worth observing — and the identities behind
      // them are exactly what must not appear in a log.
      this.logger.debug(
        `Result composition merged ${composition.removed} duplicate card(s) and left ` +
          `${composition.ambiguousGroups} ambiguous identity group(s) ungrouped`
      );
    }

    const results = composition.results;
    const page = results.slice(offset, offset + limit);

    return {
      query,
      normalizedQuery,
      results: page,
      count: page.length,
      // Derived from the AUTHORIZED set, so it never advertises rows the caller cannot
      // see. It is not a corpus total: a true total would require authorizing the whole
      // corpus, and reporting an unauthorized one would leak how much exists.
      hasMore: results.length > offset + page.length,
      mode,
      degraded,
      sourceCounts: this.countBySource(results),
    };
  }

  /**
   * Facet counts over the AUTHORIZED results, not over the candidate set.
   *
   * Counting candidates would tell the caller how many matching tickets, messages or
   * surveys exist that they are not allowed to open — a small but real information leak,
   * and the one that facet counters most often ship by accident.
   */
  private countBySource(
    results: readonly SearchResultDto[]
  ): Partial<Record<SearchSourceType, number>> {
    const counts: Partial<Record<SearchSourceType, number>> = {};

    for (const result of results) {
      counts[result.sourceType] = (counts[result.sourceType] ?? 0) + 1;
    }

    return counts;
  }
}
