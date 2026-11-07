/**
 * PHASE P-INTENT: the vocabulary of USER INTENT DISCOVERY.
 *
 * WHY THIS IS A SEPARATE CAPABILITY FROM SEARCH
 * --------------------------------------------
 * Retrieval answers "which stored rows look like this text?". Intent discovery answers a
 * different question: "given this sentence, which EXISTING capability of THIS platform is the
 * person most likely trying to reach?". The two are presented in one place (the global search
 * panel) and they are computed by different code, because they can be right and wrong
 * independently: a query may match no indexed row at all and still map cleanly onto
 * «ثبت درخواست مرخصی», and a query may match twenty tickets while suggesting nothing.
 *
 * An intent NEVER executes anything. It names a route that already exists, and the user
 * chooses it. There is no `action`, no callback and no workflow trigger anywhere in this file:
 * a suggestion is a navigation affordance, and it can only ever be that.
 *
 * WHY THE LABEL AND DESCRIPTION ARE SERVER-SIDE HERE (and nowhere else in this codebase)
 * -------------------------------------------------------------------------------------
 * The eight platform sources, and every module result, keep their human labels in the web
 * client (`SEARCH_SOURCE_LABELS`), because a label is PRESENTATION of somebody else's data.
 * An intent is not somebody else's data: the catalogue IS this platform's own vocabulary of
 * its own capabilities, it lives beside the code that decides availability, and it must be
 * filterable server-side (an unavailable intent is dropped before it is ever serialized).
 * Keeping the label next to the permission that guards the route is what keeps the two from
 * drifting. That is a deliberate, narrow deviation, recorded here.
 */

/**
 * The bounded contexts an intent may belong to.
 *
 * A closed union rather than a free string, so a typo in a catalogue entry is a compile
 * error. It is NOT the entitlement module id (see `moduleId`): the domain is which part of
 * the product this reads like, the module id is which provisioning row decides availability.
 */
export type IntentDomain =
  | 'core'
  | 'hr'
  | 'correspondence'
  | 'commerce'
  | 'inventory'
  | 'production'
  | 'financial'
  | 'reporting';

/**
 * One discoverable capability.
 *
 * EVERY FIELD IS REQUIRED TO BE TRUE. `route` must be a page that exists in
 * `apps/web/src/app` (asserted by `intent-catalogue.spec.ts` against the route list read from
 * disk), `permission` must be a string the RBAC catalogue actually declares (same spec), and
 * `moduleId`/`featureId` must name a provisioning row that really exists — otherwise the
 * availability stage would refuse the intent forever and the capability would look broken
 * rather than unconfigured.
 */
export interface IntentDefinition {
  /**
   * Stable identifier, e.g. `hr.leave.create`.
   *
   * STABLE means it is the contract: the web client must not branch on it, but operators,
   * tests and future analytics may cite it, so it is treated like a wire value and never
   * renumbered. The first segment is the `domain`.
   */
  readonly id: string;

  /** Which part of the product this capability reads like. `id`'s first segment. */
  readonly domain: IntentDomain;

  /**
   * The entitlement module id (`core_db."ModuleRegistration".moduleId`), e.g. `hr`.
   *
   * Used for the module-level availability question ONLY. Core capabilities that need no
   * provisioning row use `core`, which the registry seeds for every tenancy.
   *
   * ABSENT MEANS THE DESTINATION IS NOT MODULE-GATED AT ALL, and that is a statement about the
   * module rather than a convenience: `correspondence.controller.ts`, `core`'s personal surfaces
   * (directory, messages, notifications, calendar, trash, support-as-requester) carry no
   * `@RequiresModule(...)`/`@RequiresFeature(...)`, so there is no entitlement row that could
   * withhold them and asking the registry would only invent a condition. When this is absent the
   * availability stage asks the RBAC question and nothing else.
   */
  readonly moduleId?: string;

  /**
   * The entitlement feature id inside that module (`ModuleFeature.featureId`), when the
   * capability sits behind a feature gate. Omitted when the module-level answer is enough.
   */
  readonly featureId?: string;

  /**
   * The permission the DESTINATION ROUTE enforces, taken from that route's own `@Roles(...)`
   * decorator — never invented. `null` means the destination carries no `@Roles(...)` gate (a
   * personal surface: the directory, one's own messages, the correspondence search), in which
   * case authentication is the only gate and the availability stage asks no RBAC question.
   */
  readonly permission: string | null;

  /** App route that performs the capability. A page that exists, not a template. */
  readonly route: string;

  /** Persian display label, e.g. «ثبت درخواست مرخصی». */
  readonly label: string;

  /** One Persian line explaining what the destination is for. */
  readonly description: string;

  /**
   * Persian reason shown with the suggestion when the match was SIGNAL-BASED rather than
   * vocabulary-based (i.e. nothing specific was matched). Short, never a promise.
   */
  readonly reason: string;

  /**
   * Representative Persian utterances — what a user actually types.
   *
   * These are the embedding anchors for the semantic arm AND SPAN evidence for the deterministic
   * arm: a two- or three-word span taken from a curated sentence («ثبت مرخصی», «موجودی کالا») is
   * exactly the kind of phrase a person types, and matching it is strong evidence.
   *
   * THEY DO NOT CONTRIBUTE SINGLE TOKENS, and that is the correction this phase made. A sentence
   * contains incidental words — «چند» in «شماره داخلی فلانی چند است», «در» in «نامههای در جریان»,
   * «اطلاعات» in «اطلاعات تأمینکننده» — and treating those as this capability's vocabulary made a
   * question about anything at all score against whichever entry happened to contain a common word.
   * Vocabulary belongs in `terms`; sentences contribute spans.
   */
  readonly utterances: readonly string[];

  /** Persian domain terms (official, synonyms, related concepts) — see `intent-vocabulary.ts`. */
  readonly terms: readonly string[];

  /**
   * Curated multi-word expressions that are evidence BY THEMSELVES, whose individual words are NOT
   * this capability's vocabulary.
   *
   * WHY THIS IS SEPARATE FROM `terms`. A term is tokenized: listing «ساعت کاری» adds the single
   * tokens «ساعت» and «کاری» to the capability. That is right for a subject word and catastrophic
   * for an expression built from generic words — listing «شهر دیگری» as a term would make the bare
   * word «شهر» evidence for business travel, and «کار» evidence for leave. A COLLOCATION is
   * therefore matched as a SPAN only (two or three words, by containment), and contributes evidence
   * weighted by its own document frequency: an expression no other capability lists carries the
   * highest weight available, which is what a curated idiom deserves.
   *
   * THIS IS HOW A SENTENCE WITH NO SUBJECT WORD IS STILL UNDERSTOOD. «باید برای کار شرکت به شهر
   * دیگری بروم» contains no capability vocabulary at all; «شهر دیگری» is a two-word span that says
   * business travel and nothing else, and matching it never teaches the platform that every sentence
   * containing «شهر» is a mission.
   *
   * MUST survive `normalizeSearchText` unchanged after trimming, and be at least two words —
   * asserted by `intent-catalogue.spec.ts`.
   */
  readonly collocations?: readonly string[];

  /**
   * Tie-break, higher first, for equal scores. Small integers.
   *
   * Used where two capabilities are genuinely comparable and one is the safer default: a
   * generic `...search` intent never outranks a specific `...create` intent at the same score,
   * because sending someone to a list page when they asked to file something is the worse
   * error.
   */
  readonly priority: number;
}

/** What kind of evidence produced a suggestion. Both may be true. */
export interface IntentMatchEvidence {
  /** True when at least one curated term/utterance token was matched. */
  readonly lexical: boolean;
  /** True when the query embedding was close enough to an utterance embedding. */
  readonly semantic: boolean;
}

/**
 * One suggestion, as it crosses the API boundary.
 *
 * NO PERCENTAGE IS EXPOSED as a percentage: `score` is a number in [0,1] used for ordering,
 * and `confidence` is a TWO-VALUE bucket. The phase brief forbids presenting uncalibrated
 * numbers as if they were probabilities, and a cosine similarity between two texts is not a
 * probability of anything.
 */
export interface IntentSuggestionDto {
  readonly id: string;
  readonly label: string;
  readonly description: string;
  /** A route that exists and whose gate the actor already satisfies. */
  readonly route: string;
  /** The gating module, when the capability is module-scoped. Omitted for personal surfaces. */
  readonly moduleId?: string;
  /** Persian, explains WHY it matched: either the matched terms or the curated reason. */
  readonly reason: string;
  /**
   * The curated vocabulary tokens the query actually hit, most specific first. Empty when the
   * match was purely semantic or purely signal-based. Persian, taken from the user's own
   * normalized text and the catalogue — never from a restricted record.
   */
  readonly matchedTerms: readonly string[];
  readonly score: number;
  readonly confidence: 'HIGH' | 'MEDIUM';
  readonly matchedBy: IntentMatchEvidence;
}

/**
 * The input to one resolution.
 *
 * `queryEmbedding` is PASSED IN and never computed here: `SearchService` has already embedded
 * the query for its semantic retrieval arm, and resolving intents must not cost a second
 * provider call. A `null` embedding is the honest degraded case and the resolver simply runs
 * its deterministic arm — exactly the way search degrades.
 */
export interface IntentResolutionInput {
  /**
   * The authenticated actor this resolution is FOR. Resolved by the caller from the authenticated
   * request (`req.user.sub`) and never from a query parameter, so one caller cannot discover what
   * another could reach.
   */
  readonly userId: string;
  /** The NORMALIZED query (the same form the index was built with). */
  readonly normalizedQuery: string;
  /** The query vector, or `null` when the provider was unavailable. */
  readonly queryEmbedding: readonly number[] | null;
}

/**
 * The one question the resolver asks the platform before showing a suggestion:
 * "may THIS actor perform this capability?".
 *
 * A port rather than a concrete service so the resolver is testable without RBAC or the
 * entitlement registry, and so the permission/entitlement seam stays exactly where the rest of
 * the platform put it (`PermissionService`, `ENTITLEMENT_PORT`).
 */
export interface IntentAvailabilityPort {
  /**
   * `userId` is passed EXPLICITLY rather than read from a request context, so availability is a
   * pure function of (actor, capability) and cannot silently answer for whoever happens to be in
   * ambient state. The caller resolves it from the authenticated request, once.
   */
  isAvailable(definition: IntentDefinition, userId: string): Promise<boolean>;
}

/** The resolver's contract, so `SearchService` depends on an interface rather than a class. */
export interface IntentResolverContract {
  resolve(input: IntentResolutionInput): Promise<IntentSuggestionDto[]>;
}

/**
 * PHASE SEARCH-14: the DI token for `IntentResolverContract`.
 *
 * A STRING TOKEN BESIDE THE INTERFACE, exactly as `ENTITLEMENT_PORT` sits beside
 * `EntitlementPort`. `IntentResolverContract` is an interface, so it does not exist at runtime and
 * cannot be an injection token; without this the only way `SearchService` could reach the resolver
 * would be to import the CONCRETE `IntentResolverService`, which would drag the catalogue, the
 * entitlement port and the RBAC port into every unit test that builds a search service. The
 * module binds this token with `useExisting`, so there is still exactly one instance.
 */
export const INTENT_RESOLVER = 'IntentResolverContract';
