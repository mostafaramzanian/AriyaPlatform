/**
 * Phase P-SEARCH-SOURCE: the PLATFORM SEARCH SOURCE contract.
 *
 * WHY THIS FILE EXISTS AT ALL
 * ---------------------------
 * Global Search (49J) indexes `core_db."SearchDocument"` and re-reads every
 * candidate from its authoritative table before returning it. Both halves of that
 * sentence are Core's own: the projection writer reads Core tables, the authorizer
 * reads Core tables. An independent bounded context (Commerce first) owns its data
 * in ANOTHER database and — by design — has no Core Prisma handle, so neither half
 * can be extended to reach it. This contract is the missing boundary: the small,
 * typed seam through which such a context CONTRIBUTES searchable projections and
 * through which the platform, at query time, asks that context whether the current
 * actor may see an entity.
 *
 * THE DIRECTION OF THE DEPENDENCY
 * -------------------------------
 * The port is declared HERE, outside both Core and the contributing module. A
 * bounded context imports the TOKEN (`SEARCH_SOURCE_PORT`) and this file's types;
 * it never imports Core's Prisma service, the `SearchDocument` model, or this
 * database. The platform binding (`SearchSourceService`) is the only writer of
 * external rows, and it is the only side that touches Core persistence. The same
 * idiom `platform/audit/audit.contract.ts` and
 * `platform/user-directory/user-directory.contract.ts` already established.
 *
 * WHAT THIS CONTRACT MUST NOT BECOME
 * ----------------------------------
 *  - NOT a generic query API. There is no `search(...)`, no predicate, no
 *    `findMany(options)`. A source pushes PROJECTIONS and answers BATCH
 *    authorization questions about ids the platform already retrieved.
 *  - NOT a second search engine. Retrieval, normalization, ranking, paging and the
 *    result envelope stay exactly where they are (`src/search/**`); only storage of
 *    the projection and authorization truth change hands.
 *  - NOT a way to inject a route, a weight or an arbitrary object. The descriptor
 *    carries a route TEMPLATE that the platform validates and composes (the entity
 *    id is URL-encoded by the platform, never concatenated by the source), a
 *    weight CLASS whose numeric value is a platform constant, and every object
 *    crossing the boundary is validated key-by-key against a closed allowlist —
 *    unknown keys are REJECTED, not ignored, which is what makes "no arbitrary
 *    projection object" a property of the code rather than a promise.
 *
 * WHO OWNS WHAT (the answer this file fixes)
 * ------------------------------------------
 *   Platform owns: the index (`SearchDocument`), normalization
 *                  (`buildSearchText`), retrieval, ranking, paging, the result
 *                  envelope, source registration, and the authorization
 *                  ORCHESTRATION (which source is asked, in one batch, once).
 *   Source owns:   the entity, its text fields, its route destination, and whether
 *                  a given actor may read a given row (its own rule, evaluated
 *                  against its own database — the platform never copies it).
 */

import {
  EXTERNAL_SEARCH_SOURCE_TYPE,
  INDEX_BATCH_SIZE,
  MAX_MERGED_CANDIDATES,
  SEARCH_WEIGHT_CLASSES,
  type SearchWeightClass,
} from '../../search/search.constants';
import {
  QUERY_IDENTIFIER_FORMATS,
  type QueryIdentifierFormat,
} from '../../search/identifier-domains';
import { isSearchResultIdentity, type SearchResultIdentity } from './result-identity';

/**
 * DI token for the port. A string token, matching `AUDIT_PORT` / `USER_DIRECTORY`
 * rather than introducing a Symbol idiom used nowhere else in this repository.
 */
export const SEARCH_SOURCE_PORT = 'SearchSourcePort';

/**
 * Re-exported so a contributing module imports its whole vocabulary from ONE file.
 * Defined in `search.constants.ts`, where the weights themselves live, because the
 * weight CLASS is a ranking concept: `PRIMARY` and `SUPPORTING` map to the two
 * multipliers the platform already owns.
 */
export type { SearchWeightClass };

/** Longest accepted source key. A key is an identifier, not a sentence. */
export const MAX_SEARCH_SOURCE_KEY_LENGTH = 64;

/**
 * The source-key grammar: lowercase, dot- or hyphen-separated words, e.g.
 * `commerce.purchase-document`.
 *
 * STABLE AND NOT USER-CONTROLLED. The key is chosen by the contributing module at
 * composition time, appears in `SearchDocument.sourceKey`, and — because it is the
 * namespace the source's entity ids live in — must not collide or drift. It is
 * deliberately NOT the human label: labels live in the web client's
 * `SEARCH_SOURCE_LABELS`, exactly where the eight existing sources' labels live,
 * and re-using a label as a key would freeze presentation into storage.
 */
export const SEARCH_SOURCE_KEY_PATTERN = /^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/;

/** The module-platform id of the owning bounded context, e.g. `commerce`. */
export const MAX_SEARCH_OWNER_MODULE_ID_LENGTH = 64;
export const SEARCH_OWNER_MODULE_ID_PATTERN = /^[a-z][a-z0-9-]*$/;

/**
 * The FEATURE-id grammar and window, mirroring `ModuleFeature_featureId_format` and
 * `FEATURE_ID_PATTERN` (`platform/entitlement/dto/module-feature.dto.ts`): the same slug
 * shape a module id has, with the same 2-64 window. Declared here rather than imported so
 * this contract stays a plain module a contributing context's own tests can load without
 * pulling in `class-validator` — the reason `MAX_SEARCH_OWNER_MODULE_ID_LENGTH` above is
 * also spelled out rather than re-exported.
 */
export const MIN_SEARCH_FEATURE_ID_LENGTH = 2;
export const MAX_SEARCH_FEATURE_ID_LENGTH = 64;
export const SEARCH_FEATURE_ID_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/**
 * Longest accepted route template. Every template corresponds to a real page in
 * `apps/web/src/app`; a template longer than this is not a route.
 */
export const MAX_SEARCH_ROUTE_TEMPLATE_LENGTH = 128;

/**
 * The route-template grammar: an app-absolute path whose LAST segment may be the
 * placeholder `:id`. No scheme, no `//`, no query string, no fragment — the
 * alternatives are what would let a source inject a URL rather than name a page,
 * and they fail here.
 */
export const SEARCH_ROUTE_TEMPLATE_PATTERN = /^\/(?:[A-Za-z0-9._-]+\/)*(?:[A-Za-z0-9._-]+|:id)$/;

/** The one placeholder the platform substitutes. Case-sensitive, final segment only. */
export const SEARCH_ROUTE_ID_PLACEHOLDER = ':id';

/** Longest accepted entity id. Ids are opaque; a longer one is not an id. */
export const MAX_SEARCH_ENTITY_ID_LENGTH = 128;

/**
 * Entity-id grammar: non-empty, no whitespace, no control characters.
 *
 * `\S` excludes every Unicode whitespace character (` `, TAB, CR, LF, NBSP, …) and
 * the explicit class excludes C0/C1 controls and DEL, so an id can never carry a
 * newline into a log line, a query string or a route.
 */
export const SEARCH_ENTITY_ID_PATTERN = /^[^\s\p{Cc}]{1,128}$/u;

/**
 * Longest accepted tenant id. Same opaque-id rule; `null` is a real bucket
 * (a tenant-less source row), not "any tenant" — the projection mirrors
 * `SearchRepository`'s exact-equality predicate, which reads `IS NULL` for a
 * null-tenant caller and `= tenant` otherwise.
 */
export const MAX_SEARCH_TENANT_ID_LENGTH = 128;

/** Longest accepted result title. A title is a label, not a body. */
export const MAX_SEARCH_RESULT_TITLE_LENGTH = 200;

/**
 * How many text fields one projection record may carry, and how long each may be.
 *
 * DELIBERATELY SMALL. The projection exists to make identifiers and short human
 * labels findable (a document number, a version label) — not to index documents.
 * The bound is also the index's memory bound: the platform normalizes and stores
 * this text in `searchText`, so an unbounded part is an unbounded row.
 */
export const MAX_SEARCH_CONTENT_FIELDS = 8;
export const MAX_SEARCH_CONTENT_FIELD_LENGTH = 2000;

/**
 * Same shape for the SNIPPET fields a source returns AFTER authorization.
 *
 * The snippet builder reads at most `SNIPPET_LENGTH` (160) characters with a
 * 40-character lead, so 2000 is generous headroom, not a display limit; the bound
 * exists so one authorized result cannot make the platform hold an unbounded
 * string in memory.
 */
export const MAX_SEARCH_SNIPPET_FIELDS = 4;
export const MAX_SEARCH_SNIPPET_FIELD_LENGTH = 2000;

/**
 * The batch bounds, both re-used from the search capability rather than re-typed:
 * a projection batch is one indexer batch (`INDEX_BATCH_SIZE`), and one
 * authorization call can never exceed the merged-candidate cap — the retrieval
 * stage truncates to `MAX_MERGED_CANDIDATES` BEFORE authorization runs, so this is
 * a defensive assertion of an established invariant, not a new limit.
 */
export const MAX_SEARCH_PROJECTION_BATCH = INDEX_BATCH_SIZE;
export const MAX_SEARCH_AUTHORIZATION_BATCH = MAX_MERGED_CANDIDATES;

/**
 * Why a value crossing this boundary was not accepted.
 *
 * A CLOSED SET, and every member names a DIFFERENT operator action: an invalid
 * key means the source is mis-named, a duplicate key means two registrations
 * disagree, a shape violation means a caller is smuggling a field, an id outside
 * the requested set means a source is inventing authorization, and a requirement
 * violation means a source declared an entitlement claim the platform cannot read
 * (a feature with no module, or an id that is not a registry slug) — the one that
 * would otherwise make a source permanently invisible with no operator-visible
 * reason. Collapsing these
 * into one "invalid" code would make the log line useless at the moment it is
 * needed — the same reasoning `AuditRejectionCode` records.
 */
export type SearchSourceRejectionCode =
  | 'SOURCE_KEY_INVALID'
  | 'SOURCE_OWNER_INVALID'
  | 'SOURCE_WEIGHT_CLASS_INVALID'
  | 'SOURCE_ROUTE_TEMPLATE_INVALID'
  | 'SOURCE_REQUIREMENT_INVALID'
  | 'SOURCE_IDENTIFIER_FORMATS_INVALID'
  | 'SOURCE_IDENTITY_REPRESENTATION_INVALID'
  | 'SOURCE_DUPLICATE'
  | 'PROJECTION_BATCH_INVALID'
  | 'PROJECTION_SHAPE_INVALID'
  | 'PROJECTION_ENTITY_ID_INVALID'
  | 'PROJECTION_TENANT_INVALID'
  | 'PROJECTION_CONTENT_INVALID'
  | 'PROJECTION_TIMESTAMP_INVALID'
  | 'REMOVAL_IDS_INVALID'
  | 'AUTHORIZATION_RESULT_INVALID'
  | 'IDENTITY_RESULT_INVALID';

/** The result of a pure validation. Validators never throw. */
export type SearchSourceValidation =
  { readonly ok: true } | { readonly ok: false; readonly code: SearchSourceRejectionCode };

/**
 * What a contributing module declares about itself, ONCE, at composition time.
 *
 * Four fields are required by code that exists:
 *   `key`         — the namespace of its rows and the dispatch key at query time;
 *   `ownerModuleId` — which module a registered source belongs to, so a failure
 *                   can name an owner (module-platform ids, e.g. `commerce`);
 *   `weightClass` — which of the platform's TWO existing ranking multipliers the
 *                   source participates under (see `search.constants.ts`);
 *   `routeTemplate` — the page an authorized result navigates to. A template,
 *                   never a concrete URL: the platform composes the href and
 *                   URL-encodes the entity id itself.
 *
 * TWO OPTIONAL fields state the source's ENTITLEMENT REQUIREMENT, and they exist
 * because a source's rows can only be reachable while the tenancy is entitled to the
 * capability they belong to:
 *   `requiredModuleId`  — the Core module id (`ModuleRegistration.moduleId`) whose
 *                   enablement and tenant scope must hold;
 *   `requiredFeatureId` — the feature inside that module (`ModuleFeature.featureId`),
 *                   when the rows belong to a FEATURE rather than to the module as a
 *                   whole.
 *
 * WHY THE PLATFORM ASKS THIS QUESTION AND THE SOURCE DOES NOT. Whether a tenancy holds
 * a capability is Core's fact, and §43.6 keeps the decision at the boundary: the
 * contributing module DECLARES ids (it never reads the entitlement tables, and never
 * decides), and the platform asks its ENTITLEMENT port at query time. The declaration
 * is therefore DATA on a validated descriptor — a renamed field or a `SOURCE_
 * REQUIREMENT_INVALID` id is a startup refusal — rather than an entitlement check
 * written inside the source, which would be a second decision path free to drift from
 * the guard the destination route already carries.
 *
 * A descriptor with NEITHER field is a source with no entitlement requirement and is
 * always available to every tenancy — the honest shape for the platform's own sources
 * and for a context whose rows are reachable by everyone signed in. `requiredFeatureId`
 * WITHOUT `requiredModuleId` is refused: a feature is addressed by its module, so the
 * pair is not optional in the other direction (the same rule
 * `combineEntitlementRequirement` applies to a controller's decorators).
 *
 * NOT here, deliberately: a display label (labels live in the web client, where
 * the eight existing sources' labels live), a numeric weight (a value the source
 * may not choose), an entity-type vocabulary (the platform does not model another
 * module's business fields), and a version (the contract is validated on every
 * crossing, so an incompatible projection fails closed rather than drifting).
 */
export interface SearchSourceDescriptor {
  readonly key: string;
  readonly ownerModuleId: string;
  readonly weightClass: SearchWeightClass;
  readonly routeTemplate: string;
  /**
   * The entitlement module whose enablement and tenant scope gate these rows. Absent
   * means the source declares no requirement. Never a business enum: a module exists
   * when a registry row exists.
   */
  readonly requiredModuleId?: string;
  /**
   * The entitlement feature inside `requiredModuleId`. Absent means the module level is
   * the whole requirement. Present only WITH `requiredModuleId` — see the interface doc.
   */
  readonly requiredFeatureId?: string;
  /**
   * WHICH SEARCHABLE IDENTIFIER FORMATS THIS SOURCE'S ROWS CARRY (Phase IDENTIFIER-HARDENING).
   *
   * The platform recognises a business identifier in a query and treats it as a HARD CONSTRAINT on the
   * part of the index that carries it: for those rows, the identifier retrieval path is the only way a
   * candidate may be found, so a query naming a code that does NOT exist can no longer be answered with
   * a semantically similar row belonging to somebody else. That rule is scoped by OWNERSHIP, and this
   * field is the declaration that scopes it: a source states which formats its rows carry, and the
   * platform constrains exactly those sources for exactly those formats (`identifier-domains.ts`).
   *
   * IT IS THE SOURCE'S FACT, NOT THE PLATFORM'S. The platform must not know that `hr.leave-request`
   * carries employee codes (that is HR's business object), and it must not assume that every source
   * belongs to one of the two identifier domains — a source that declares nothing is never constrained
   * by anything, and keeps its ordinary hybrid behaviour.
   *
   * VALUES ARE VALIDATED AGAINST THE CLOSED SET THE EXTRACTOR PRODUCES (`QUERY_IDENTIFIER_FORMATS`), so
   * a typo — or a format the platform never emits — is a STARTUP REFUSAL
   * (`SOURCE_IDENTIFIER_FORMATS_INVALID`) rather than a constraint that silently never applies. That is
   * the fail-closed direction: a misspelled declaration must not quietly leave a source unconstrained.
   */
  readonly identifierFormats?: readonly QueryIdentifierFormat[];
  /**
   * WHICH REPRESENTATION OF A SUBJECT THIS SOURCE'S ENTITY IS (Phase HR-SEARCH-5).
   *
   * Read ONLY when this source's result and another source's result carry the same deduplication
   * identity AND their scores are within the platform's identity-tie epsilon — see
   * `SEARCH_SOURCE_IDENTITY_REPRESENTATIONS` for the two members and why the declaration is a closed
   * vocabulary rather than a number. Absent means "no opinion": the source never wins such a tie.
   *
   * IT IS NOT A RANKING INPUT. It changes no weight, no class and no formula; two results that differ in
   * relevance are ordered by their scores alone.
   */
  readonly identityRepresentation?: SearchSourceIdentityRepresentation;
}

/**
 * One entity the source wants searchable.
 *
 * `searchContent` is the RAW text fields the source has decided are searchable —
 * typically identifiers and short human labels. The PLATFORM joins and normalizes
 * them through its one pipeline (`buildSearchText` → `normalizeSearchText`); a
 * source never normalizes text itself, so a second normalization implementation
 * cannot exist, and the query path cannot disagree with the index about what a
 * word is.
 *
 * There is NO title here. A title is content, and the index stores no raw content:
 * presentation data is returned at AUTHORIZATION time, for rows the actor may
 * actually read. Storing it would make the index a second, less-guarded copy of
 * private text — the same rule `SearchDocument` documents as "NO RAW TEXT".
 */
export interface SearchProjectionRecord {
  readonly entityId: string;
  /** `null` is a real bucket (a tenant-less source row), never "any tenant". */
  readonly tenantId: string | null;
  readonly searchContent: readonly string[];
  /** The source row's own `updatedAt` (or `createdAt` when immutable). */
  readonly sourceUpdatedAt: Date;
}

/**
 * The authenticated actor, resolved SERVER-SIDE by the platform.
 *
 * Built from the request context and nothing else — no query parameter, header or
 * body field can state an actor or a tenant. A source must treat `tenantId` as
 * the tenant boundary and evaluate `userId` against ITS OWN rules; the platform
 * never tells a source what its authorization is.
 *
 * THE THIRD FIELD, AND WHY IT EXISTS (Phase HR-SEARCH-1)
 * -----------------------------------------------------
 * `permissions` is the actor's EFFECTIVE permission set for THIS request, resolved
 * SERVER-SIDE by the platform through the runtime's own `PermissionSource` binding
 * — the same port, and the same answer, the global `RolesGuard` consults for the
 * route, and, like `userId` and `tenantId`, unreachable from any query parameter,
 * header or body field. It is here because the two halves of a source's rule need
 * different inputs: the TENANT says which rows are addressable at all, and a
 * bounded context that owns its own permission vocabulary (HR's `hr.leave.read` /
 * `hr.leave.read.self` / `hr.leave.read.team`) has no other way to evaluate its OWN
 * rule — importing Core's RBAC to ask would re-couple that context to Core, which
 * is the coupling ADR-0006 exists to remove.
 *
 * IT IS IDENTITY, NOT A DECISION. The platform carries what the actor holds; it
 * never says what that means for a row. A source still decides: it maps the
 * strings to its own scopes, re-reads its own rows, and answers only about ids it
 * was asked about. A source that receives an empty list must fail closed.
 */
export interface SearchSourceActorContext {
  readonly userId: string;
  readonly tenantId: string | null;
  /** The actor's effective permission names; `[]` means "none", never "all". */
  readonly permissions: readonly string[];
}

/**
 * A batch authorization question about ids the platform ALREADY retrieved.
 *
 * BATCHED BY CONSTRUCTION: the platform groups candidates by source and issues
 * ONE call per source — never one call per row (the phase brief's no-N+1 rule,
 * mirrored all the way from `SearchAuthorizer`, which groups by source type for
 * the same reason).
 */
export interface SearchSourceAuthorizationRequest {
  readonly actor: SearchSourceActorContext;
  readonly entityIds: readonly string[];
}

/**
 * One authorized result's presentation data.
 *
 * A source returns an entry ONLY for an entity the actor may read; an entity it
 * omits is silently dropped by the platform — omitted is the shape of
 * "unauthorized", exactly as `SearchAuthorizer` drops a candidate whose
 * authoritative row is gone. `snippetFields` are plain text (never HTML), read
 * from the source's own row at authorization time; the platform builds the
 * snippet and the match offsets from them with the SAME builder every platform
 * source uses.
 *
 * `aggregateEntityId`, AND WHY A SOURCE MAY NEED IT (PHASE SEARCH-CORRESPONDENCE-2)
 * ------------------------------------------------------------------------------
 * A source whose entity is too large for ONE index row stores several rows — passages — and each row is
 * retrieved, scored and authorized independently. That is a STORAGE decision and must not become a
 * PRESENTATION decision: the caller searched for one letter, not for its third paragraph.
 *
 * So an entry may state the ENTITY it is a part of. When it does, the platform
 *   * presents the aggregate entity in `sourceId` and composes the route from it, so the card navigates
 *     to the authoritative record, exactly as `SearchResultDto.sourceId` already promises ("Id of the
 *     AUTHORITATIVE row, not of the projection row");
 *   * keeps ONE card per aggregate id per source, the highest-scoring one, so `count`, `hasMore`,
 *     `sourceCounts`, facets and paging count LETTERS rather than passages.
 *
 * OMITTING IT IS THE DEFAULT AND CHANGES NOTHING: every existing source's entry keeps its own id and
 * remains its own card, byte-identically. The value is validated with the same id rule `entityId` uses,
 * and it is never trusted for authorization — the entry exists only because this id was ALREADY
 * authorized, and the aggregate id is a presentation fact derived from that same authorization read.
 */
export interface SearchSourceAuthorizedEntry {
  readonly entityId: string;
  readonly title: string;
  readonly snippetFields: readonly string[];
  readonly timestamp: Date;
  /**
   * The entity this row is a PART of, when one entity is indexed as several rows. Absent means "this row
   * IS the entity", which is the shape every source except a chunking one declares.
   */
  readonly aggregateEntityId?: string;
}

/** A source's answer. A subset of the requested ids, or empty. */
export interface SearchSourceAuthorizationResult {
  readonly entries: readonly SearchSourceAuthorizedEntry[];
}

/**
 * What a bounded context implements and registers.
 *
 * ONE method, and that is the whole interactive surface: the platform asks about
 * ids, the source answers with the rows it permits. Projection submission is not
 * a callback the source implements — it is a call the source MAKES on the handle
 * `register` returns (see `RegisteredSearchSource`), which is what binds writes to
 * the registered key and makes a cross-namespace write structurally impossible.
 */
/**
 * PHASE HR-SEARCH-5: WHAT A SOURCE DECIDED ABOUT WHETHER A QUERY IS ITS BUSINESS AT ALL.
 *
 * THE DEFECT THIS EXISTS FOR. Retrieval answers "which of my rows resemble this query", and a
 * nearest-neighbour arm always has an answer: a query that names an organization unit genuinely
 * resembles the people in that unit, so a person card is returned for a question that was never about
 * finding a person. No similarity threshold can repair that — the resemblance is real; the QUERY'S
 * SUBJECT is what the index cannot see.
 *
 * SO THE OWNER ANSWERS IT. Only the source knows which subjects its own data can and cannot speak
 * about, so the platform asks it, as an OPTIONAL capability of the adapter. The platform's generic
 * ranking code learns nothing about any module's vocabulary; a source that declares nothing behaves
 * exactly as before.
 *
 *  * `ALLOW`     — the query is this source's business (or the source cannot tell and does not need to).
 *  * `SUPPRESS`  — the source states its data is NOT an answer to this query. Its candidates are removed
 *                  BEFORE the merge, so they consume no candidate budget, reach no authorizer and
 *                  contribute nothing to results, counts, facets, `hasMore` or pagination.
 *  * `UNCERTAIN` — the source will not vouch for it. Read CONSERVATIVELY, as `SUPPRESS`: presenting a
 *                  confident card the owner would not stand behind is the failure mode being fixed.
 *
 * THREE PROPERTIES THE DECISION MUST HAVE, AND WHY
 *  * SYNCHRONOUS AND PURE. The advisor is a function of the normalized query alone: no database, no
 *    provider call, no clock, no randomness. That is what makes it deterministic, bounded in cost, and
 *    testable with neither Postgres nor an API key — and it is why "an external AI request per
 *    keystroke" cannot be introduced here without changing this signature first.
 *  * CONSERVATIVE. `SUPPRESS` is reserved for queries the source is SURE are not its business. Over-
 *    suppression is a visible regression on real discovery queries, which is what the datasets measure
 *    in both directions.
 *  * INDEPENDENT OF AUTHORIZATION AND TENANCY. It is asked BEFORE authorization and receives no actor
 *    and no tenant, so it cannot become an access decision, cannot vary per user, and cannot leak who
 *    exists. It is NOT permission to read anything: every candidate that survives it still passes its
 *    own source's authorization unchanged.
 */
export const SEARCH_SOURCE_RELEVANCE = {
  ALLOW: 'ALLOW',
  SUPPRESS: 'SUPPRESS',
  UNCERTAIN: 'UNCERTAIN',
} as const;

export type SearchSourceRelevanceDecision =
  (typeof SEARCH_SOURCE_RELEVANCE)[keyof typeof SEARCH_SOURCE_RELEVANCE];

/** A relevance question: the query, in the PLATFORM's own normalized form. */
export interface SearchSourceRelevanceRequest {
  /**
   * The query through `normalizeForQuery` — the SAME string the retrieval arms searched with, never the
   * raw text. Handing over the normalized form is what makes the answer reproducible (the same words
   * the index stores) and keeps a source from having to own a second normalization implementation.
   */
  readonly normalizedQuery: string;
}

/**
 * A batch identity question about ids the platform ALREADY AUTHORIZED for this actor.
 *
 * SEE `SearchSourceAdapter.deduplicationIdentities`. `entityIds` is a SUBSET of the ids the adapter
 * returned from `authorize` in this same search: a source is never asked to assign an identity to a
 * candidate it did not authorize.
 */
export interface SearchSourceIdentityRequest {
  readonly actor: SearchSourceActorContext;
  readonly entityIds: readonly string[];
}

/**
 * One assigned identity: the entity, and the opaque group key its source derived for it.
 *
 * `identity` is a `SearchResultIdentity` — see `result-identity.ts` for what it means, why it is opaque,
 * why it is tenant-scoped and what it explicitly is NOT (an access token, a grant, an ownership claim).
 */
export interface SearchSourceIdentityAssignment {
  readonly entityId: string;
  readonly identity: SearchResultIdentity;
}

/** A source's answer: an identity for some (possibly none) of the ids it authorized. */
export interface SearchSourceIdentityResult {
  readonly assignments: readonly SearchSourceIdentityAssignment[];
}

/**
 * PHASE HR-SEARCH-5: WHERE THIS SOURCE SITS WHEN TWO INDEPENDENTLY AUTHORIZED RESULTS PRESENT THE SAME
 * SUBJECT.
 *
 * THE ONE CHOICE THE PLATFORM CANNOT MAKE FOR A SOURCE. When a grouping key matches, exactly one card is
 * shown; deciding WHICH one is a fact about what each source's entity IS, and only the sources know it.
 * Declaring it is therefore the source's job, and the declaration is a closed, two-member vocabulary
 * rather than a number, so a module cannot promote itself by editing its own descriptor:
 *
 *  * `RECORD`  — this source's entity is a record ABOUT the subject, carrying the subject's own
 *                organizational attributes. It is the richer representation of the two, and the
 *                destination it offers is the subject's own record.
 *  * `ACCOUNT` — this source's entity IS the subject's account (a login identity).
 *
 * ABSENT means "no opinion", and a source with no opinion never wins a near-tie. The declaration
 * applies ONLY inside one matched identity group and ONLY when the two candidate scores are within the
 * platform's identity-tie epsilon: a genuinely more relevant card wins on its own relevance, and this
 * field never changes a source's weight, its ranking class or the ranking formula.
 */
export const SEARCH_SOURCE_IDENTITY_REPRESENTATIONS = ['RECORD', 'ACCOUNT'] as const;

export type SearchSourceIdentityRepresentation =
  (typeof SEARCH_SOURCE_IDENTITY_REPRESENTATIONS)[number];

export interface SearchSourceAdapter {
  readonly descriptor: SearchSourceDescriptor;
  authorize(request: SearchSourceAuthorizationRequest): Promise<SearchSourceAuthorizationResult>;

  /**
   * OPTIONAL. Is this query this source's business at all? See `SEARCH_SOURCE_RELEVANCE`.
   *
   * A source OMITS this method to keep its existing behaviour exactly (every query allowed), which is
   * why it is not part of the required adapter. It is synchronous by signature, so an implementation
   * cannot consult a database or a model provider at request time.
   *
   * A THROWING OR MALFORMED ADVISOR SUPPRESSES THAT ONE SOURCE ONLY. The registry catches, logs by
   * source key (never the query text) and reads the refusal as `SUPPRESS` — fail-closed for the source
   * that misbehaved, invisible to every other source and to the response.
   */
  relevance?(request: SearchSourceRelevanceRequest): SearchSourceRelevanceDecision;

  /**
   * OPTIONAL. Which of the ids this adapter ALREADY AUTHORIZED present the same subject as some other
   * source's result? See `SearchSourceIdentityRequest`.
   *
   * WHY THIS IS A SEPARATE CALL AND NOT A FIELD ON THE AUTHORIZATION ENTRY. An authorization answer is a
   * PERMISSION statement: this actor may read this entity. An identity is a COMPOSITION fact: this entity
   * and that one are the same subject. Folding the second into the first would put a grouping key inside
   * the object the platform treats as the authorization result, where it would be one edit away from
   * being read as a permission. Keeping them apart means the authorization contract's shape and its
   * closed key allowlist are untouched, and an identity can only ever be produced for an id that
   * authorization has ALREADY approved in this request.
   *
   * FAIL-CLOSED MEANS "NO DEDUPLICATION", NOT "NO RESULTS": an omission, a throw or an unvalidatable
   * answer leaves every authorized result visible and simply ungrouped. Two independently authorized
   * cards is the pre-existing, correct behaviour — hiding one would be the failure, and this capability
   * can never hide anything.
   */
  deduplicationIdentities?(
    request: SearchSourceIdentityRequest
  ): Promise<SearchSourceIdentityResult>;
}

/**
 * What one `project(...)` call did.
 *
 * `skipped` lists records whose content normalized to nothing: they are
 * legitimately unmatchable (a field of punctuation), so they are not written —
 * the same rule the indexer applies and the `searchText_nonblank` CHECK enforces —
 * and they are REPORTED rather than silently dropped.
 *
 * A rejected call wrote NOTHING. Validation is whole-batch, before any write:
 * a batch containing one malformed record is refused in full, so a caller can
 * never half-apply a projection and believe it succeeded.
 */
export type SearchSourceProjectionResult =
  | {
      readonly status: 'indexed';
      readonly indexed: number;
      readonly embedded: number;
      readonly skipped: readonly string[];
    }
  | { readonly status: 'rejected'; readonly code: SearchSourceRejectionCode };

/** What one `remove(...)` call did. Idempotent: removing absent rows is `removed: 0`. */
export type SearchSourceRemovalResult =
  | { readonly status: 'removed'; readonly removed: number }
  | { readonly status: 'rejected'; readonly code: SearchSourceRejectionCode };

/**
 * The writer handle `register` returns — BOUND to one source key.
 *
 * The key is not a parameter of `project`/`remove`, and that is the point: a
 * registered source physically cannot write into another source's namespace
 * (`project` cannot name someone else's key) and cannot reach a platform source's
 * rows at all (the platform's own sources are written by the indexer, never
 * through this port). Every call is validated and answered; none throws for bad
 * DATA — a throw here would be a storage failure, not a refusal.
 */
export interface RegisteredSearchSource {
  readonly descriptor: SearchSourceDescriptor;
  project(records: readonly SearchProjectionRecord[]): Promise<SearchSourceProjectionResult>;
  remove(entityIds: readonly string[]): Promise<SearchSourceRemovalResult>;
}

/** The port a bounded context depends on. */
export interface SearchSourcePort {
  /**
   * Registers a source and returns its writer handle.
   *
   * THROWS `SearchSourceRegistrationError` — rather than returning a refusal —
   * because this is a COMPOSITION call made once at startup by the same code that
   * must fix it: a malformed descriptor or a duplicate key means the process was
   * assembled wrong, and starting up with a source half-registered would be a
   * silent, unsearchable state. Registration is application composition, not an
   * end-user operation: there is no HTTP route for it and no permission.
   */
  register(adapter: SearchSourceAdapter): RegisteredSearchSource;
}

/** The typed registration failure. Carries one closed rejection code. */
export class SearchSourceRegistrationError extends Error {
  constructor(
    readonly code: SearchSourceRejectionCode,
    message?: string
  ) {
    super(message ?? code);
    this.name = 'SearchSourceRegistrationError';
  }
}

/**
 * One authorized EXTERNAL row, as the query path consumes it.
 *
 * `navigation` is composed by the platform from the registered template — never
 * returned by the source — so a result can never point anywhere the descriptor
 * did not name at registration time.
 */
export interface AuthorizedExternalSearchSource {
  readonly sourceKey: string;
  readonly entityId: string;
  readonly title: string;
  readonly snippetFields: readonly string[];
  readonly timestamp: Date;
  /**
   * The entity this row is a PART of, when the source stated one. `undefined` is the normal case and
   * means "this row is the entity"; when present, the query path presents it instead of `entityId`
   * (see the href note above).
   */
  readonly aggregateEntityId?: string;
  readonly navigation: { readonly href: string };
}

/**
 * The candidate identity of an external row: (`sourceKey`, `entityId`) under the
 * `EXTERNAL` marker — the same triple the unique index keys on, spelled the way
 * the merge and dispatch code needs it.
 *
 * Separate from `candidateKey(sourceType, sourceId)` in `search-ranking.ts` on
 * purpose: that function's shape is pinned by its spec and by every platform
 * source, and an external row's identity is NOT `(sourceType, sourceId)` — two
 * sources may both hold `abc`.
 */
export function externalCandidateKey(sourceKey: string, entityId: string): string {
  return `${EXTERNAL_SEARCH_SOURCE_TYPE}:${sourceKey}:${entityId}`;
}

/**
 * Composes a result's href from the REGISTERED template and an entity id.
 *
 * The template is validated at registration (`SEARCH_ROUTE_TEMPLATE_PATTERN` plus
 * the dot-segment rule in `validateSearchSourceRouteTemplate`), and the id is
 * URL-ENCODED here, by the platform — so `/`, `?`, `#` and every other
 * path-significant character an id might contain becomes opaque text rather than
 * structure. A source never builds a URL; it names a page once and the platform
 * fills in one encoded segment.
 */
export function composeRouteHref(template: string, entityId: string): string {
  const at = template.lastIndexOf(SEARCH_ROUTE_ID_PLACEHOLDER);
  if (at === -1) return template;

  return (
    template.slice(0, at) +
    encodeURIComponent(entityId) +
    template.slice(at + SEARCH_ROUTE_ID_PLACEHOLDER.length)
  );
}

/** A plain object: not null, not an array, prototype `Object.prototype` or `null`. */
function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/**
 * True when `value` carries no key outside `allowed`.
 *
 * THE ALLOWLIST IS ENFORCED, NOT ASSUMED, and that is what turns "do not index
 * secrets" and "no arbitrary projection object" into properties of the boundary:
 * an extra field is a REJECTION code, not something silently dropped, so a source
 * that tries to smuggle a credential, an audit blob or an entity snapshot learns
 * about it at the call it made rather than discovering it in a JSON response
 * months later.
 */
function hasOnlyKeys(value: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(value).every((key) => allowed.includes(key));
}

function isValidEntityId(value: unknown): boolean {
  return (
    typeof value === 'string' &&
    value !== '.' &&
    value !== '..' &&
    SEARCH_ENTITY_ID_PATTERN.test(value) &&
    value.length <= MAX_SEARCH_ENTITY_ID_LENGTH
  );
}

function isValidTenantId(value: unknown): value is string | null {
  if (value === null) return true;
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= MAX_SEARCH_TENANT_ID_LENGTH &&
    SEARCH_ENTITY_ID_PATTERN.test(value)
  );
}

function isValidTimestamp(value: unknown): value is Date {
  return value instanceof Date && Number.isFinite(value.getTime());
}

/**
 * Exactly the keys one descriptor may carry. Nothing else crosses registration.
 *
 * An allowlist rather than a shape check, for the reason `PROJECTION_RECORD_KEYS` gives:
 * a descriptor that tried to declare a display label, a numeric weight or an arbitrary
 * ranking hint learns about it at the call it made, rather than being quietly ignored.
 */
const DESCRIPTOR_KEYS = [
  'key',
  'ownerModuleId',
  'weightClass',
  'routeTemplate',
  'requiredModuleId',
  'requiredFeatureId',
  'identifierFormats',
  'identityRepresentation',
];

/**
 * Validates one descriptor.
 *
 * Pure and exported: the registry calls it, but the spec pins it directly, and a
 * contributing module's own tests can call it without booting Nest — the same
 * reason `validateAuditReadQuery` is a plain function.
 */
export function validateSearchSourceDescriptor(descriptor: unknown): SearchSourceValidation {
  if (!isPlainRecord(descriptor)) return { ok: false, code: 'SOURCE_KEY_INVALID' };
  if (!hasOnlyKeys(descriptor, DESCRIPTOR_KEYS)) {
    return { ok: false, code: 'SOURCE_KEY_INVALID' };
  }

  const { key, ownerModuleId, weightClass, routeTemplate, requiredModuleId, requiredFeatureId } =
    descriptor;

  // BEFORE anything else about the declaration ids: a format this platform cannot recognise would
  // leave the source silently UNCONSTRAINED, which is the failure mode the field exists to prevent.
  if (!isValidIdentifierFormats(descriptor.identifierFormats)) {
    return { ok: false, code: 'SOURCE_IDENTIFIER_FORMATS_INVALID' };
  }

  if (
    typeof key !== 'string' ||
    key.length === 0 ||
    key.length > MAX_SEARCH_SOURCE_KEY_LENGTH ||
    !SEARCH_SOURCE_KEY_PATTERN.test(key)
  ) {
    return { ok: false, code: 'SOURCE_KEY_INVALID' };
  }

  if (
    typeof ownerModuleId !== 'string' ||
    ownerModuleId.length === 0 ||
    ownerModuleId.length > MAX_SEARCH_OWNER_MODULE_ID_LENGTH ||
    !SEARCH_OWNER_MODULE_ID_PATTERN.test(ownerModuleId)
  ) {
    return { ok: false, code: 'SOURCE_OWNER_INVALID' };
  }

  if (
    typeof weightClass !== 'string' ||
    !(SEARCH_WEIGHT_CLASSES as readonly string[]).includes(weightClass)
  ) {
    return { ok: false, code: 'SOURCE_WEIGHT_CLASS_INVALID' };
  }

  // The requirement is validated BEFORE the route template so a descriptor that is wrong
  // about entitlement is refused for that reason rather than for whichever field happened
  // to be checked first — the operator action is "declare the right ids", not "fix the URL".
  if (!isValidRequirement(requiredModuleId, requiredFeatureId)) {
    return { ok: false, code: 'SOURCE_REQUIREMENT_INVALID' };
  }

  // The identity-representation declaration is validated BEFORE the route template for the same reason
  // the requirement is: a descriptor that is wrong about WHO ITS ENTITY IS should be refused for that
  // reason, and the operator action is "declare one of the two members", not "fix the URL".
  if (!isValidIdentityRepresentation(descriptor.identityRepresentation)) {
    return { ok: false, code: 'SOURCE_IDENTITY_REPRESENTATION_INVALID' };
  }

  return validateSearchSourceRouteTemplate(routeTemplate);
}

/**
 * True when a descriptor's identity-representation declaration is well-formed.
 *
 * THREE WAYS TO BE WRONG, all refused rather than coerced:
 *  1. present but not a string;
 *  2. present but outside the closed two-member vocabulary — a typo here would leave the source
 *     silently winning no tie, which looks exactly like a source that declared nothing;
 *  3. `null`/`undefined` mixed with a value is fine, but an explicit `null` is not: absence is spelled by
 *     OMITTING the field, so "no opinion" has exactly one spelling in the code and in the descriptor.
 */
function isValidIdentityRepresentation(value: unknown): boolean {
  if (value === undefined) return true;

  return (
    typeof value === 'string' &&
    (SEARCH_SOURCE_IDENTITY_REPRESENTATIONS as readonly string[]).includes(value)
  );
}

/**
 * True when a descriptor's entitlement requirement is well-formed.
 *
 * THREE WAYS TO BE WRONG, and each is a refusal rather than a coercion:
 *  1. `requiredModuleId` present but not a registry slug (`ModuleRegistration.moduleId`'s
 *     own shape and bound, which `ownerModuleId` is already checked against) — a typo here
 *     would leave the source silently unreachable, because no registration row could ever
 *     match it;
 *  2. `requiredFeatureId` present but not a feature slug (`ModuleFeature_featureId_format`'s
 *     shape and 2-64 window) — same failure, one level down;
 *  3. `requiredFeatureId` present with NO `requiredModuleId`. Features are ADDRESSED by
 *     their module, so this declaration has no module level to ask about and is refused
 *     rather than read as a module-less feature. It is the exact rule
 *     `combineEntitlementRequirement` applies to `@RequiresFeature` without `@RequiresModule`.
 *
 * `undefined` on both is the valid "no requirement" shape.
 */
function isValidRequirement(moduleId: unknown, featureId: unknown): boolean {
  if (moduleId === undefined && featureId === undefined) return true;

  if (
    typeof moduleId !== 'string' ||
    moduleId.length === 0 ||
    moduleId.length > MAX_SEARCH_OWNER_MODULE_ID_LENGTH ||
    !SEARCH_OWNER_MODULE_ID_PATTERN.test(moduleId)
  ) {
    return false;
  }

  if (featureId === undefined) return true;

  return (
    typeof featureId === 'string' &&
    featureId.length >= MIN_SEARCH_FEATURE_ID_LENGTH &&
    featureId.length <= MAX_SEARCH_FEATURE_ID_LENGTH &&
    SEARCH_FEATURE_ID_PATTERN.test(featureId)
  );
}

/**
 * True when a descriptor's identifier declaration is well-formed.
 *
 * FOUR WAYS TO BE WRONG, and all four are refused rather than tolerated, because the field is a
 * SECURITY-ADJACENT declaration: an unrecognised value would leave a source's rows outside the
 * identifier constraint while looking like a correct declaration in review.
 *
 *  1. present but not an array;
 *  2. EMPTY — a declaration of nothing is not a declaration. Omit the field instead, so "no formats"
 *     has exactly one spelling in the code and in the descriptor;
 *  3. A MEMBER OUTSIDE THE CLOSED SET the extractor emits (`QUERY_IDENTIFIER_FORMATS`) — a typo, a
 *     retired format, or one this platform version does not produce;
 *  4. A DUPLICATE — one format, one mention, the same rule the projection and authorization
 *     validators apply to ids, so the constraint set the registry derives is a set by construction.
 *
 * `undefined` is the valid "this source carries no recognised identifier format" shape: most sources
 * have no code contract at all (a message, a survey, a group title), and they must not have to say so.
 */
function isValidIdentifierFormats(formats: unknown): boolean {
  if (formats === undefined) return true;
  if (!Array.isArray(formats) || formats.length === 0) return false;
  if (formats.length > QUERY_IDENTIFIER_FORMATS.length) return false;

  const seen = new Set<string>();

  for (const format of formats) {
    if (typeof format !== 'string') return false;
    if (!(QUERY_IDENTIFIER_FORMATS as readonly string[]).includes(format)) return false;
    if (seen.has(format)) return false;
    seen.add(format);
  }

  return true;
}

/**
 * Validates a route template.
 *
 * THREE RULES, and each refuses a class of injected URL rather than a spelling:
 *   1. the grammar (`SEARCH_ROUTE_TEMPLATE_PATTERN`): an app-absolute path whose
 *      last segment is a plain segment or `:id` — no scheme, no `//`, no `?`,
 *      no `#`, no `:` anywhere else;
 *   2. no `.` or `..` SEGMENT — the two dot-only paths are path traversal once
 *      the template is resolved, and the pattern above cannot exclude them
 *      because `.` is a legal filename character;
 *   3. the length bound.
 */
export function validateSearchSourceRouteTemplate(template: unknown): SearchSourceValidation {
  if (typeof template !== 'string' || template.length === 0) {
    return { ok: false, code: 'SOURCE_ROUTE_TEMPLATE_INVALID' };
  }

  if (template.length > MAX_SEARCH_ROUTE_TEMPLATE_LENGTH) {
    return { ok: false, code: 'SOURCE_ROUTE_TEMPLATE_INVALID' };
  }

  if (!SEARCH_ROUTE_TEMPLATE_PATTERN.test(template)) {
    return { ok: false, code: 'SOURCE_ROUTE_TEMPLATE_INVALID' };
  }

  const segments = template.split('/').slice(1);
  for (const segment of segments) {
    if (segment === '.' || segment === '..') {
      return { ok: false, code: 'SOURCE_ROUTE_TEMPLATE_INVALID' };
    }
  }

  return { ok: true };
}

/**
 * Validates a whole adapter at registration time: the descriptor AND the one
 * method the platform will call.
 *
 * DELIBERATELY LOOSER THAN THE DATA VALIDATORS. The strict key allowlist applies
 * to DATA that crosses the boundary at runtime (projections, authorization
 * results) — that is where "no arbitrary object" is enforced. An ADAPTER is a
 * composition-time dependency: a `class CommerceSearchSource implements
 * SearchSourceAdapter` (prototype methods, class fields, test-double helpers)
 * must be registrable, so this check only asserts what the platform will
 * actually touch — a non-null object with a valid descriptor and a callable
 * `authorize`. A mis-wired provider fails HERE, at startup, instead of at the
 * first search.
 */
export function validateSearchSourceAdapter(adapter: unknown): SearchSourceValidation {
  if (typeof adapter !== 'object' || adapter === null || Array.isArray(adapter)) {
    return { ok: false, code: 'SOURCE_KEY_INVALID' };
  }

  const candidate = adapter as Record<string, unknown>;
  if (typeof candidate.authorize !== 'function') {
    return { ok: false, code: 'SOURCE_KEY_INVALID' };
  }

  // PHASE HR-SEARCH-5: the two OPTIONAL capabilities must be callable when they are present. Omission
  // is the valid "does not implement it" shape; `undefined` explicitly is the same as omission; any
  // other non-function value is a mis-wiring that would otherwise surface as a silent no-op at the
  // first search, so it is refused here, at composition time.
  for (const capability of ['relevance', 'deduplicationIdentities'] as const) {
    const value = candidate[capability];
    if (value !== undefined && typeof value !== 'function') {
      return { ok: false, code: 'SOURCE_KEY_INVALID' };
    }
  }

  return validateSearchSourceDescriptor(candidate.descriptor);
}

/** Exactly the keys one projection record may carry. Nothing else is projected. */
const PROJECTION_RECORD_KEYS = ['entityId', 'tenantId', 'searchContent', 'sourceUpdatedAt'];

/** Validates ONE projection record. Exported so the spec pins each rule alone. */
export function validateSearchProjectionRecord(record: unknown): SearchSourceValidation {
  if (!isPlainRecord(record)) return { ok: false, code: 'PROJECTION_SHAPE_INVALID' };
  if (!hasOnlyKeys(record, PROJECTION_RECORD_KEYS)) {
    return { ok: false, code: 'PROJECTION_SHAPE_INVALID' };
  }

  if (!('entityId' in record) || !('tenantId' in record) || !('searchContent' in record)) {
    return { ok: false, code: 'PROJECTION_SHAPE_INVALID' };
  }

  if (!isValidEntityId(record.entityId)) {
    return { ok: false, code: 'PROJECTION_ENTITY_ID_INVALID' };
  }

  if (!isValidTenantId(record.tenantId)) {
    return { ok: false, code: 'PROJECTION_TENANT_INVALID' };
  }

  if (!isValidTimestamp(record.sourceUpdatedAt)) {
    return { ok: false, code: 'PROJECTION_TIMESTAMP_INVALID' };
  }

  const content = record.searchContent;
  if (
    !Array.isArray(content) ||
    content.length === 0 ||
    content.length > MAX_SEARCH_CONTENT_FIELDS
  ) {
    return { ok: false, code: 'PROJECTION_CONTENT_INVALID' };
  }

  for (const part of content) {
    if (typeof part !== 'string' || part.length > MAX_SEARCH_CONTENT_FIELD_LENGTH) {
      return { ok: false, code: 'PROJECTION_CONTENT_INVALID' };
    }
  }

  return { ok: true };
}

/**
 * Validates a projection BATCH as a unit — bounds and every record.
 *
 * WHOLE-BATCH, matching `project`'s all-or-nothing refusal: one malformed record
 * yields ONE code and NO write. An empty batch is valid and a no-op.
 */
export function validateSearchProjectionBatch(records: unknown): SearchSourceValidation {
  if (!Array.isArray(records)) return { ok: false, code: 'PROJECTION_BATCH_INVALID' };
  if (records.length > MAX_SEARCH_PROJECTION_BATCH) {
    return { ok: false, code: 'PROJECTION_BATCH_INVALID' };
  }

  for (const record of records) {
    const validation = validateSearchProjectionRecord(record);
    if (!validation.ok) return validation;
  }

  return { ok: true };
}

/**
 * Validates a removal id list: same id rule, same batch bound, empty allowed.
 *
 * NO SILENT DEDUPE HERE — the caller's list is validated as given; the service
 * dedupes before the delete, because "remove the same id twice" is a legitimate
 * retry and must be a no-op rather than an error.
 */
export function validateSearchSourceRemovalIds(entityIds: unknown): SearchSourceValidation {
  if (!Array.isArray(entityIds)) return { ok: false, code: 'REMOVAL_IDS_INVALID' };
  if (entityIds.length > MAX_SEARCH_PROJECTION_BATCH) {
    return { ok: false, code: 'REMOVAL_IDS_INVALID' };
  }

  for (const id of entityIds) {
    if (!isValidEntityId(id)) return { ok: false, code: 'REMOVAL_IDS_INVALID' };
  }

  return { ok: true };
}

/**
 * Exactly the keys one authorization result may carry. Nothing else crosses back.
 *
 * `aggregateEntityId` is listed because a source that indexes one entity as several rows must be able to
 * say which entity those rows present (see `SearchSourceAuthorizedEntry`). It stays OPTIONAL: a source
 * that does not chunk never spells it, and its answer is validated exactly as before.
 */
const AUTHORIZATION_RESULT_KEYS = ['entries'];
const AUTHORIZED_ENTRY_KEYS = [
  'entityId',
  'title',
  'snippetFields',
  'timestamp',
  'aggregateEntityId',
];

/**
 * Validates what a source's `authorize` returned.
 *
 * THE UNTRUSTED DIRECTION OF THE BOUNDARY. A source may return only ids the
 * platform asked about — an id outside `requested` is refused as
 * `AUTHORIZATION_RESULT_INVALID` rather than tolerated, because accepting it would
 * make the result set a place a source could inject rows the index never
 * retrieved. Duplicates are refused for the same reason: one id, one entry.
 *
 * A refusal drops the WHOLE answer for that source (the caller treats it as "no
 * authorized rows"), which is the fail-closed reading: a malformed answer must
 * never resolve to a partially trusted result.
 */
export function validateSearchSourceAuthorizationResult(
  result: unknown,
  requested: readonly string[]
): SearchSourceValidation {
  if (!isPlainRecord(result)) return { ok: false, code: 'AUTHORIZATION_RESULT_INVALID' };
  if (!hasOnlyKeys(result, AUTHORIZATION_RESULT_KEYS)) {
    return { ok: false, code: 'AUTHORIZATION_RESULT_INVALID' };
  }

  const { entries } = result;
  if (!Array.isArray(entries) || entries.length > requested.length) {
    return { ok: false, code: 'AUTHORIZATION_RESULT_INVALID' };
  }

  const asked = new Set(requested);
  const seen = new Set<string>();

  for (const entry of entries) {
    if (!isPlainRecord(entry)) return { ok: false, code: 'AUTHORIZATION_RESULT_INVALID' };
    if (!hasOnlyKeys(entry, AUTHORIZED_ENTRY_KEYS)) {
      return { ok: false, code: 'AUTHORIZATION_RESULT_INVALID' };
    }

    const { entityId, title, snippetFields, timestamp } = entry;

    if (typeof entityId !== 'string' || !asked.has(entityId) || seen.has(entityId)) {
      return { ok: false, code: 'AUTHORIZATION_RESULT_INVALID' };
    }
    seen.add(entityId);

    if (
      typeof title !== 'string' ||
      title.trim().length === 0 ||
      title.length > MAX_SEARCH_RESULT_TITLE_LENGTH
    ) {
      return { ok: false, code: 'AUTHORIZATION_RESULT_INVALID' };
    }

    if (!Array.isArray(snippetFields) || snippetFields.length > MAX_SEARCH_SNIPPET_FIELDS) {
      return { ok: false, code: 'AUTHORIZATION_RESULT_INVALID' };
    }

    for (const field of snippetFields) {
      if (typeof field !== 'string' || field.length > MAX_SEARCH_SNIPPET_FIELD_LENGTH) {
        return { ok: false, code: 'AUTHORIZATION_RESULT_INVALID' };
      }
    }

    if (!isValidTimestamp(timestamp)) {
      return { ok: false, code: 'AUTHORIZATION_RESULT_INVALID' };
    }

    // OPTIONAL, AND VALIDATED WHEN PRESENT. A malformed aggregate id is a refusal of the WHOLE answer, not
    // a dropped field: a source that mis-states which entity a row presents is making a PRESENTATION claim
    // the platform cannot verify, and silently ignoring it would show the passage as its own card — the
    // exact duplicate this capability exists to prevent.
    if (entry.aggregateEntityId !== undefined && !isValidEntityId(entry.aggregateEntityId)) {
      return { ok: false, code: 'AUTHORIZATION_RESULT_INVALID' };
    }
  }

  return { ok: true };
}

/**
 * True when a relevance advisor's answer is one of the three declared decisions.
 *
 * ANYTHING ELSE IS A REFUSAL, and the registry reads a refusal as `SUPPRESS` for that one source. The
 * direction matters: an advisor that answered `"allow"`, `true` or `undefined` has not vouched for the
 * query, and treating an unrecognised answer as permission would make a typo a relevance hole.
 */
export function validateSearchSourceRelevanceDecision(
  decision: unknown
): decision is SearchSourceRelevanceDecision {
  return (
    typeof decision === 'string' &&
    (Object.values(SEARCH_SOURCE_RELEVANCE) as readonly string[]).includes(decision)
  );
}

/** Exactly the keys one identity assignment may carry. Nothing else crosses back. */
const IDENTITY_ASSIGNMENT_KEYS = ['entityId', 'identity'];

/**
 * Validates what a source's `deduplicationIdentities` returned.
 *
 * THE SAME UNTRUSTED DIRECTION AS `validateSearchSourceAuthorizationResult`, with one extra rule that is
 * specific to this capability: an assignment may name ONLY an id the source already authorized, because
 * an identity for an id outside that set would let a source claim that a row it never vouched for is the
 * same subject as somebody else's — a grouping decision about a row the actor may not read.
 *
 * A `null`/`undefined` answer is VALID and means "no identities": a source that has nothing to say must
 * not have to construct an empty object. A malformed answer is not repaired — the caller discards the
 * whole answer for that source, which leaves every authorized result visible and ungrouped. That is the
 * fail-closed direction for a composition fact: it can cost a duplicate card, never a hidden result.
 */
export function validateSearchSourceIdentityResult(
  result: unknown,
  authorizedEntityIds: readonly string[]
): SearchSourceValidation {
  if (result === null || result === undefined) return { ok: true };
  if (!isPlainRecord(result) || !hasOnlyKeys(result, ['assignments'])) {
    return { ok: false, code: 'IDENTITY_RESULT_INVALID' };
  }

  const { assignments } = result;
  if (!Array.isArray(assignments) || assignments.length > authorizedEntityIds.length) {
    return { ok: false, code: 'IDENTITY_RESULT_INVALID' };
  }

  const authorized = new Set(authorizedEntityIds);
  const seen = new Set<string>();

  for (const assignment of assignments) {
    if (!isPlainRecord(assignment) || !hasOnlyKeys(assignment, IDENTITY_ASSIGNMENT_KEYS)) {
      return { ok: false, code: 'IDENTITY_RESULT_INVALID' };
    }

    const { entityId, identity } = assignment;

    if (typeof entityId !== 'string' || !authorized.has(entityId) || seen.has(entityId)) {
      return { ok: false, code: 'IDENTITY_RESULT_INVALID' };
    }
    seen.add(entityId);

    if (!isSearchResultIdentity(identity)) {
      return { ok: false, code: 'IDENTITY_RESULT_INVALID' };
    }
  }

  return { ok: true };
}
