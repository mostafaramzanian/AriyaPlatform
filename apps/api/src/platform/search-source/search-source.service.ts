import { Inject, Injectable, Logger } from '@nestjs/common';
import { buildSearchText } from '../../search/persian-normalize';
import { ENTITLEMENT_PORT, type EntitlementPort } from '../entitlement/entitlement.contract';
import {
  EXTERNAL_SEARCH_SOURCE_TYPE,
  SEARCH_WEIGHT_CLASS_FACTORS,
  MAX_MERGED_CANDIDATES,
} from '../../search/search.constants';
import type { QueryIdentifierFormat } from '../../search/identifier-domains';
import { SearchDocumentWriter, type IndexableSearchDocument } from './search-document.writer';
import {
  SearchSourceRegistrationError,
  composeRouteHref,
  externalCandidateKey,
  validateSearchProjectionBatch,
  validateSearchSourceAdapter,
  validateSearchSourceAuthorizationResult,
  validateSearchSourceIdentityResult,
  validateSearchSourceRelevanceDecision,
  validateSearchSourceRemovalIds,
  SEARCH_SOURCE_RELEVANCE,
  type AuthorizedExternalSearchSource,
  type RegisteredSearchSource,
  type SearchProjectionRecord,
  type SearchSourceActorContext,
  type SearchSourceAdapter,
  type SearchSourceDescriptor,
  type SearchSourceIdentityRepresentation,
  type SearchSourcePort,
  type SearchSourceProjectionResult,
  type SearchSourceRemovalResult,
} from './search-source.contract';
import type { SearchResultIdentity } from './result-identity';

/**
 * Phase P-SEARCH-SOURCE: the platform's search source registry, the ingestion
 * boundary, and the query-time authorization dispatcher — one object, because all
 * three answer questions about the same fact ("which sources are registered in
 * this process"), and splitting them would create two places where that fact can
 * disagree with itself.
 *
 * WHO CALLS WHAT
 * --------------
 *  - A bounded context calls `register(adapter)` once, at composition time, and
 *    uses the returned handle to submit projections and removals. It never sees
 *    Core persistence: the writer it ultimately reaches is inside this module.
 *  - The query path (`SearchService`) calls `weightMultiplier` for ranking and
 *    `authorize` for the candidacy of `EXTERNAL` rows — one batched call per
 *    source, never one per row.
 *
 * WHAT THIS CLASS REFUSES TO DO
 * -----------------------------
 *  - It never reads a source's database. There is no Prisma handle here except the
 *    one held by `SearchDocumentWriter`, which writes the PLATFORM's index.
 *  - It never interprets a source's text. Normalization is `buildSearchText`, the
 *    platform's one pipeline; ranking is `search-ranking`; snippets are built by
 *    the caller from the fields a source returns AFTER authorization.
 *  - It never lets a failure become a partial answer: an adapter that throws, or a
 *    result that fails validation, yields NO rows for that source — logged with
 *    its source key, fail-closed, while every other source and every platform
 *    source keep their results.
 *
 * PHASE SEARCH-ENTITLEMENT: THE SOURCE-AVAILABILITY GATE
 * -----------------------------------------------------
 * The registry is also where a source's ENTITLEMENT REQUIREMENT is answered, because
 * this is the one object that holds every registered descriptor — the declaration and
 * the decision therefore cannot be read from two places that disagree. `availableSourceKeys()`
 * asks the platform's `ENTITLEMENT_PORT` (the SAME seam `ModuleEntitlementGuard` and
 * `IntentAvailabilityService` consult, and the same one `HrModule`'s controllers ride)
 * about each source that DECLARED a `requiredModuleId`, ONCE per source per call, and the
 * query path resolves that set once per search request.
 *
 * IT LIVES HERE RATHER THAN IN THE SOURCE. Whether a tenancy holds a capability is Core's
 * fact (§43.6), so a bounded context declares ids and never asks; a source that checked its
 * own entitlement would need Core's registry, would re-decide a question the destination
 * route's guard already decides, and would drift from it. HR's `LeaveSearchSourceService`
 * therefore carries no entitlement import at all.
 *
 * FAIL-CLOSED, AND BOUNDED. A source with no declaration is available to everyone; a source
 * whose decision refuses, throws, or cannot be made contributes NO keys, so its candidates
 * are dropped before authorization — never authorized and then hidden, which would leak
 * their existence through the ranking, the page size and the facet counts.
 */
@Injectable()
export class SearchSourceService implements SearchSourcePort {
  private readonly logger = new Logger(SearchSourceService.name);

  /**
   * Registered sources, keyed by source key. A `Map` (not an object literal) so
   * every lookup is prototype-safe by construction — the hazard
   * `ProvisioningProviderRegistry` documents for `'constructor'`-style keys
   * cannot arise here.
   */
  private readonly sources = new Map<string, RegisteredSource>();

  constructor(
    private readonly writer: SearchDocumentWriter,
    // The entitlement seam, injected as the PORT rather than as the concrete service: the
    // registry must be unable to reach the admin writes, and the port is the only thing
    // exported by the module that owns them. Not `@Optional()`: a module that wires an
    // external source must provide the decision, so an incomplete composition fails at BOOT
    // rather than starting up and then serving rows the tenancy was never sold.
    @Inject(ENTITLEMENT_PORT) private readonly entitlement: EntitlementPort
  ) {}

  /**
   * Registers a source. See `SearchSourcePort.register`: this THROWS a typed
   * `SearchSourceRegistrationError` for a malformed descriptor or a duplicate key,
   * because registration is composition — the caller is the code that must fix it,
   * and starting with a half-registered source would be a silent state.
   */
  register(adapter: SearchSourceAdapter): RegisteredSearchSource {
    const validation = validateSearchSourceAdapter(adapter);
    if (!validation.ok) {
      throw new SearchSourceRegistrationError(
        validation.code,
        `Search source rejected: ${validation.code}`
      );
    }

    const { descriptor } = adapter;
    if (this.sources.has(descriptor.key)) {
      throw new SearchSourceRegistrationError(
        'SOURCE_DUPLICATE',
        `Search source ${descriptor.key} is already registered`
      );
    }

    this.sources.set(descriptor.key, { descriptor, adapter });
    this.logger.log(
      `Registered search source ${descriptor.key} (owner ${descriptor.ownerModuleId}, ` +
        `weight ${descriptor.weightClass}, route ${descriptor.routeTemplate})`
    );

    return {
      descriptor,
      project: (records) => this.project(descriptor.key, records),
      remove: (entityIds) => this.remove(descriptor.key, entityIds),
    };
  }

  /** Every registered source, for diagnostics. A copy: callers cannot mutate the registry. */
  list(): SearchSourceDescriptor[] {
    return [...this.sources.values()].map((source) => source.descriptor);
  }

  /**
   * The ranking multiplier of a registered EXTERNAL source, or `null` when the key
   * is not registered in this process.
   *
   * Used as `ExternalSourceWeightResolver` by the merge step, where `null` means
   * "exclude the candidate": a row whose owning source is absent has no
   * authorization rule available either, so it must not surface.
   */
  weightMultiplier(sourceKey: string): number | null {
    const source = this.sources.get(sourceKey);
    if (!source) return null;

    return SEARCH_WEIGHT_CLASS_FACTORS[source.descriptor.weightClass];
  }

  /**
   * The registered source keys that DECLARED they carry `format` (Phase IDENTIFIER-HARDENING).
   *
   * ONE SYNCHRONOUS PASS over the registry's own descriptors, read by the query path ONCE per search
   * and only when the query actually named a code — no database, no adapter call, no entitlement
   * decision. It answers "which parts of the index may a recognised identifier constrain?" and nothing
   * else: the constraint itself is applied by `SearchService` through the platform's own domain rule
   * (`identifier-domains.ts`), which is why this method returns KEYS and not a decision.
   *
   * AN UNREGISTERED SOURCE KEY CANNOT APPEAR HERE by construction (the registry is the list), so a
   * source that is not registered in this process — or that declared nothing — contributes no
   * namespace and its rows are never constrained by a format it never claimed.
   */
  identifierSourceKeys(format: QueryIdentifierFormat): readonly string[] {
    const keys: string[] = [];

    for (const [sourceKey, source] of this.sources) {
      if (source.descriptor.identifierFormats?.includes(format)) keys.push(sourceKey);
    }

    return keys;
  }

  /**
   * PHASE HR-SEARCH-5: the registered sources whose OWN relevance policy refused this query.
   *
   * THE ASK, NOT THE DECISION. This method knows that a source may have an opinion; it knows nothing
   * about what any opinion is, which is what keeps every module's vocabulary out of the platform. It runs
   * ONE SYNCHRONOUS PASS over the registry's in-memory adapters, so it costs no statement, no adapter
   * round trip and no entitlement decision — the whole reason the advisor's signature is synchronous.
   *
   * WHERE IT SITS IN THE PIPELINE: before the merge and before authorization. A refused source's
   * candidates therefore consume no `MAX_MERGED_CANDIDATES` budget, are never handed to an authorizer,
   * and cannot reach a result, a count, a facet, `hasMore` or a page. That is the only placement from
   * which "this source did not contribute" is true of every downstream number at once.
   *
   * THREE REFUSAL PATHS, ONE MEANING. An advisor that returns `SUPPRESS`, one that returns `UNCERTAIN`,
   * and one that returns something unrecognisable or throws are all read as "not this source's business".
   * The direction is deliberate: `UNCERTAIN` is not permission, and an unparseable answer is not
   * permission either. A source that chose to answer has vouched; a source that broke has not.
   *
   * ONLY THAT SOURCE IS AFFECTED. Each adapter is asked inside its own try/catch, so a policy bug in one
   * contributing context cannot suppress another context's results or the platform's own sources — the
   * separation the whole contract exists for, applied to a new axis.
   *
   * NOTHING PER-QUERY IS LOGGED. The warning names the SOURCE KEY and the decision, never the query: a
   * relevance refusal is often about a sensitive subject, and the query text is exactly the thing this
   * path must not copy into an operator's log.
   */
  suppressIrrelevant(normalizedQuery: string): ReadonlySet<string> {
    const suppressed = new Set<string>();

    for (const [sourceKey, source] of this.sources) {
      const advisor = source.adapter.relevance;
      if (typeof advisor !== 'function') continue;

      let decision: unknown;
      try {
        decision = advisor.call(source.adapter, { normalizedQuery });
      } catch (error) {
        this.logger.warn(
          `Search source ${sourceKey} could not decide query relevance - its candidates are suppressed for this search: ${
            error instanceof Error ? error.message : 'unknown error'
          }`
        );
        suppressed.add(sourceKey);
        continue;
      }

      if (!validateSearchSourceRelevanceDecision(decision)) {
        this.logger.warn(
          `Search source ${sourceKey} returned an unrecognised relevance decision - its candidates are suppressed for this search`
        );
        suppressed.add(sourceKey);
        continue;
      }

      if (decision === SEARCH_SOURCE_RELEVANCE.ALLOW) continue;

      this.logger.debug(
        `Search source ${sourceKey} declared itself ${decision} for this query - its candidates are suppressed`
      );
      suppressed.add(sourceKey);
    }

    return suppressed;
  }

  /**
   * The representative role a REGISTERED source declared, or `null` when it declared none.
   *
   * Read by the composition stage only, and only inside one matched identity group whose scores are
   * within the identity-tie epsilon. `null` means "no opinion", and a source with no opinion never wins
   * such a tie. An unregistered key answers `null` for the same reason `weightMultiplier` answers `null`:
   * there is no declaration to read.
   */
  identityRepresentation(sourceKey: string): SearchSourceIdentityRepresentation | null {
    return this.sources.get(sourceKey)?.descriptor.identityRepresentation ?? null;
  }

  /**
   * PHASE HR-SEARCH-5: the deduplication identities of the ids each source ALREADY AUTHORIZED.
   *
   * THE SEQUENCE IS THE GUARANTEE. `authorized` is what `authorize` just returned for THIS actor, so an
   * identity can only ever be attached to a result the actor may read. A source is never asked about a
   * candidate it refused, which is what makes "identity is derived after authorization" a property of the
   * call graph rather than a comment.
   *
   * ONE CALL PER SOURCE, BATCHED, AND NONE FOR THE SOURCES THAT CANNOT ANSWER. A source that did not
   * implement `deduplicationIdentities` costs zero calls and contributes nothing to the map, so its
   * results are simply never grouped — the previous behaviour exactly.
   *
   * FAIL-CLOSED MEANS UNGROUPED, NEVER HIDDEN. A throw, a malformed answer, an id outside the authorized
   * set: the whole answer for that source is discarded and logged by source key. Every authorized result
   * stays visible. Losing an identity can cost a duplicate card; inventing one could merge two people, so
   * the safe direction here is obvious and this method can only take it.
   *
   * The returned map is keyed by the same `externalCandidateKey` the authorization map uses, so the
   * composition stage joins the two without a second lookup shape.
   */
  async identify(
    actor: SearchSourceActorContext,
    authorized: ReadonlyArray<{ sourceKey: string; entityId: string }>
  ): Promise<Map<string, SearchResultIdentity>> {
    const identities = new Map<string, SearchResultIdentity>();
    if (authorized.length === 0) return identities;

    const bySource = new Map<string, string[]>();
    for (const entry of authorized) {
      const ids = bySource.get(entry.sourceKey);
      if (ids) ids.push(entry.entityId);
      else bySource.set(entry.sourceKey, [entry.entityId]);
    }

    const groups = await Promise.all(
      [...bySource.entries()].map(([sourceKey, entityIds]) =>
        this.identifySource(actor, sourceKey, [...new Set(entityIds)])
      )
    );

    for (const group of groups) {
      for (const [key, identity] of group) identities.set(key, identity);
    }

    return identities;
  }

  /**
   * One source's identity round trip.
   *
   * The request is built HERE from the actor and the ids the source itself authorized, so a source can
   * never be asked about an id it did not vouch for, and `tenantId` is the TRUSTED actor tenant — never a
   * value that arrived with a projection or with the query string.
   */
  private async identifySource(
    actor: SearchSourceActorContext,
    sourceKey: string,
    entityIds: readonly string[]
  ): Promise<Array<readonly [string, SearchResultIdentity]>> {
    const source = this.sources.get(sourceKey);
    if (!source) return [];

    const capability = source.adapter.deduplicationIdentities;
    if (typeof capability !== 'function') return [];

    let raw: unknown;
    try {
      raw = await capability.call(source.adapter, { actor, entityIds: [...entityIds] });
    } catch (error) {
      this.logger.error(
        `Search source ${sourceKey} identity assignment failed - its results stay visible and ungrouped: ${
          error instanceof Error ? error.message : 'unknown error'
        }`
      );
      return [];
    }

    const validation = validateSearchSourceIdentityResult(raw, entityIds);
    if (!validation.ok) {
      this.logger.error(
        `Search source ${sourceKey} returned an invalid identity answer (${validation.code}) - its results stay visible and ungrouped`
      );
      return [];
    }

    if (raw === null || raw === undefined) return [];

    const { assignments } = raw as {
      assignments: ReadonlyArray<{ entityId: string; identity: SearchResultIdentity }>;
    };

    return assignments.map(
      (assignment) =>
        [externalCandidateKey(sourceKey, assignment.entityId), assignment.identity] as const
    );
  }

  /**
   * The registered source keys this TENANCY may use right now.
   *
   * THE GATE THE DESTINATION ROUTE ALREADY HAS, APPLIED TO RETRIEVAL. A source whose rows
   * belong to a capability the tenancy does not hold has no business appearing in results:
   * the result would navigate into a `403`, and its mere presence would describe a
   * capability the tenant was not sold. The requirement is DECLARED by the source's own
   * validated descriptor (`requiredModuleId` / `requiredFeatureId`) and DECIDED here by the
   * platform's entitlement port, so no source decides its own reachability (§43.6).
   *
   * ONE DECISION PER APPLICABLE SOURCE — the bound is a property of this loop, not a
   * promise: at most one `decide` call per registered source that declared a requirement,
   * and ZERO calls for the sources that declared none. The caller resolves this set ONCE
   * per search request, so the cost is one decision per declared requirement per search,
   * never one per candidate.
   *
   * THE TENANT IS NEVER A PARAMETER, here or on the port: `decide` reads it from
   * `RequestContextService` — the same authority `ModuleRegistryService.resolve()` and the
   * route guards use — so a caller cannot ask about another tenant even by mistake, and the
   * `tenantId` this registry received for authorization cannot widen availability.
   *
   * FAIL-CLOSED ON EVERY BRANCH: a refusal, a throw, a malformed answer all mean the same
   * thing here — NOT available. A source that becomes unavailable is logged once, by source
   * key and refusal code, with no tenant id: an operator reads `FEATURE_DISABLED` and knows
   * which switch to look at, while the log line stays free of tenancy.
   */
  async availableSourceKeys(): Promise<ReadonlySet<string>> {
    const available = new Set<string>();

    for (const [sourceKey, source] of this.sources) {
      const { requiredModuleId, requiredFeatureId } = source.descriptor;

      // No declaration: the source is reachable by every tenancy, and the port is not asked
      // a question the descriptor did not pose.
      if (requiredModuleId === undefined) {
        available.add(sourceKey);
        continue;
      }

      try {
        const decision = await this.entitlement.decide({
          moduleId: requiredModuleId,
          ...(requiredFeatureId === undefined ? {} : { featureId: requiredFeatureId }),
        });

        if (decision.ok) {
          available.add(sourceKey);
          continue;
        }

        this.logger.warn(
          `Search source ${sourceKey} is not available to this tenancy (${decision.failure}) - its candidates are dropped`
        );
      } catch (error) {
        // A registry that cannot answer does not make the source reachable. The cause is
        // logged for an operator and never reaches the response.
        this.logger.error(
          `Search source ${sourceKey} availability could not be decided - its candidates are dropped: ${
            error instanceof Error ? error.message : 'unknown error'
          }`
        );
      }
    }

    return available;
  }

  /**
   * Authorizes and hydrates `EXTERNAL` candidates: ONE call per source, batched.
   *
   * GROUPS BY SOURCE KEY, exactly as `SearchAuthorizer` groups by source type, so
   * the whole stage costs one adapter call per contributing source regardless of
   * how many candidates arrived. Ids are deduplicated before the call, so a row
   * found by both retrieval arms costs one id, not two.
   *
   * Every failure path here yields NO rows for that source and a log line that
   * names the source: unknown key, over-bound request, adapter throw, malformed or
   * unvalidatable answer. Nothing in this method can surface a row the source did
   * not explicitly return for an id the platform explicitly asked about.
   */
  async authorize(
    actor: SearchSourceActorContext,
    candidates: ReadonlyArray<{ sourceKey: string; entityId: string }>
  ): Promise<Map<string, AuthorizedExternalSearchSource>> {
    const bySource = new Map<string, string[]>();
    for (const candidate of candidates) {
      const ids = bySource.get(candidate.sourceKey);
      if (ids) ids.push(candidate.entityId);
      else bySource.set(candidate.sourceKey, [candidate.entityId]);
    }

    const groups = await Promise.all(
      [...bySource.entries()].map(([sourceKey, entityIds]) =>
        this.authorizeSource(actor, sourceKey, dedupeIds(entityIds))
      )
    );

    const authorized = new Map<string, AuthorizedExternalSearchSource>();
    for (const group of groups) {
      for (const entry of group) {
        authorized.set(externalCandidateKey(entry.sourceKey, entry.entityId), entry);
      }
    }

    return authorized;
  }

  /**
   * One source's authorization round trip.
   *
   * The request is built HERE from the actor and the ids, so a source can never be
   * asked about an id the platform did not retrieve, and `tenantId` is the
   * TRUSTED actor tenant — never a value that arrived with a projection or with
   * the query string.
   */
  private async authorizeSource(
    actor: SearchSourceActorContext,
    sourceKey: string,
    entityIds: readonly string[]
  ): Promise<AuthorizedExternalSearchSource[]> {
    const source = this.sources.get(sourceKey);
    if (!source) {
      this.logger.warn(
        `Search source ${sourceKey} is not registered in this runtime - ${entityIds.length} candidate(s) dropped`
      );
      return [];
    }

    if (entityIds.length > MAX_MERGED_CANDIDATES) {
      // Unreachable through the query path (candidates are truncated before this
      // stage); a real check, not an assertion, because a future caller could
      // otherwise hand a source an unbounded batch.
      this.logger.error(
        `Search source ${sourceKey} was asked about ${entityIds.length} ids, over the ${MAX_MERGED_CANDIDATES} bound - dropped`
      );
      return [];
    }

    let raw: unknown;
    try {
      raw = await source.adapter.authorize({ actor, entityIds: [...entityIds] });
    } catch (error) {
      // §31 failure semantics, the established search reading: a source that cannot
      // answer contributes nothing, and the search still answers correctly for
      // everything else. The cause is logged for an operator and is NOT exposed in
      // the response.
      this.logger.error(
        `Search source ${sourceKey} authorization failed - its candidates are dropped: ${
          error instanceof Error ? error.message : 'unknown error'
        }`
      );
      return [];
    }

    const validation = validateSearchSourceAuthorizationResult(raw, entityIds);
    if (!validation.ok) {
      this.logger.error(
        `Search source ${sourceKey} returned an invalid authorization result (${validation.code}) - its candidates are dropped`
      );
      return [];
    }

    const entries = (raw as { entries: readonly AuthorizedEntryShape[] }).entries;

    return entries.map((entry) => ({
      sourceKey,
      entityId: entry.entityId,
      title: entry.title,
      snippetFields: entry.snippetFields,
      timestamp: entry.timestamp,
      // PHASE SEARCH-CORRESPONDENCE-2: the entity this row presents, when the source indexed one entity as
      // several rows. `undefined` for every source that does not chunk, so their answers are unchanged.
      ...(entry.aggregateEntityId !== undefined
        ? { aggregateEntityId: entry.aggregateEntityId }
        : {}),
      // The href is composed by the PLATFORM from the registered template; the
      // identifier is URL-encoded, so it cannot alter the path it is placed in.
      // FROM THE AGGREGATE ID WHEN THERE IS ONE: a card must open the authoritative record, and a
      // passage id would address a document that does not exist as a route.
      navigation: {
        href: composeRouteHref(
          source.descriptor.routeTemplate,
          entry.aggregateEntityId ?? entry.entityId
        ),
      },
    }));
  }

  /**
   * The ingestion boundary: validate the whole batch, normalize through the
   * platform pipeline, write through the platform writer.
   *
   * The row this produces is an `EXTERNAL` row whose `sourceKey` is the ONE the
   * handle was bound to — there is no parameter through which a caller could write
   * into another source's namespace, and the platform's own source types are not
   * reachable from this method at all.
   *
   * Tenant: `record.tenantId` is the SOURCE's tenant for that row, taken from the
   * source's own data — not from the searcher's request. It is what the retrieval
   * path filters on, in exact-equality form, and it is a snapshot: the source
   * re-checks the actor at query time through `authorize`, so a stale snapshot
   * cannot leak a row the actor may no longer read.
   */
  private async project(
    sourceKey: string,
    records: readonly SearchProjectionRecord[]
  ): Promise<SearchSourceProjectionResult> {
    const validation = validateSearchProjectionBatch(records);
    if (!validation.ok) {
      // Nothing was written: refusal is whole-batch, so a caller can never
      // half-apply a projection and believe it succeeded.
      return { status: 'rejected', code: validation.code };
    }

    const documents: IndexableSearchDocument[] = [];
    const skipped: string[] = [];

    for (const record of records) {
      const searchText = buildSearchText(record.searchContent);

      if (searchText.length === 0) {
        // Legitimately unmatchable (punctuation-only content): not written, and
        // REPORTED — the `searchText_nonblank` CHECK and the writer would both
        // refuse it, and a silent drop would be a projection the caller believes
        // it made.
        skipped.push(record.entityId);
        continue;
      }

      documents.push({
        sourceType: EXTERNAL_SEARCH_SOURCE_TYPE,
        sourceKey,
        sourceId: record.entityId,
        tenantId: record.tenantId,
        searchText,
        sourceUpdatedAt: record.sourceUpdatedAt,
      });
    }

    // A projection call is its own write pass: the embedding latch resets here, so
    // one unavailable-provider batch does not suppress the next call's attempt.
    this.writer.beginPass();
    const result = await this.writer.write(documents);

    return { status: 'indexed', indexed: result.written, embedded: result.embedded, skipped };
  }

  /**
   * Removes rows from the index. Bound to the handle's source key, idempotent, and
   * a no-op for ids that are not there.
   */
  private async remove(
    sourceKey: string,
    entityIds: readonly string[]
  ): Promise<SearchSourceRemovalResult> {
    const validation = validateSearchSourceRemovalIds(entityIds);
    if (!validation.ok) return { status: 'rejected', code: validation.code };

    const removed = await this.writer.remove(
      EXTERNAL_SEARCH_SOURCE_TYPE,
      sourceKey,
      dedupeIds(entityIds)
    );

    return { status: 'removed', removed };
  }
}

/** What the registry stores per source key. */
interface RegisteredSource {
  descriptor: SearchSourceDescriptor;
  adapter: SearchSourceAdapter;
}

/**
 * The shape inside a validated authorization result. Structurally identical to
 * `SearchSourceAuthorizedEntry`; declared once here so the mapping below does not
 * re-import a type it has already validated at runtime.
 */
interface AuthorizedEntryShape {
  entityId: string;
  title: string;
  snippetFields: readonly string[];
  timestamp: Date;
  /** Present only when the source indexed one entity as several rows. Validated above. */
  aggregateEntityId?: string;
}

/**
 * Removes duplicates and empty values from an id list, preserving order.
 *
 * Deliberately the same rule (and the same reason) as `dedupeIds` in
 * `user-directory.contract.ts`: a retry that sends the same ids twice must cost
 * one lookup, and order is preserved so a log line reads like the caller's list.
 */
function dedupeIds(ids: readonly string[]): string[] {
  const seen = new Set<string>();
  const unique: string[] = [];

  for (const id of ids) {
    if (typeof id !== 'string' || id.length === 0 || seen.has(id)) continue;
    seen.add(id);
    unique.push(id);
  }

  return unique;
}
