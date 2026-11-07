import { Logger } from '@nestjs/common';
import { RequestContextService } from '../common/request-context.service';
import { PermissionSource } from '../platform/auth/permission-source.contract';
import { type AIGatewayContract } from '../platform/ai/ai-gateway.contract';
import { SearchAuthorizer } from './search-authorizer.service';
import { SearchRepository } from './search.repository';
import { SearchService } from './search.service';
import { SearchSourceService } from '../platform/search-source/search-source.service';
import { externalCandidateKey } from '../platform/search-source/search-source.contract';
import type { IntentResolverContract } from './intent/intent.types';
import {
  SEARCH_RESULT_IDENTITY_PERSON_ACCOUNT,
  deriveSearchResultIdentity,
} from '../platform/search-source/result-identity';
import {
  EMBEDDING_DIMENSIONS,
  IDENTIFIER_MATCH_SCORE,
  LEXICAL_WEIGHT,
  PRIMARY_SOURCE_WEIGHT,
  SEARCH_MODE,
} from './search.constants';

/**
 * Phase 49J/AI-ARCH-HARDENING (§19/§28): the SEMANTIC ARM of Global Search —
 * what it asks of the AI gateway and what it does with the answers.
 *
 *  - a correct-width vector runs the semantic arm (HYBRID, not degraded);
 *  - a wrong-width vector or a failed execution DEGRADES to lexical — the lexical
 *    arm still ran, the response never throws, and the client is told `degraded`
 *    without being told why;
 *  - the gateway receives `{ moduleId: 'search' }` and nothing provider-shaped:
 *    this class has no import from `src/ai` at all (asserted by ai-boundaries).
 *
 * The repository is empty-result mocked, so `assemble` short-circuits before the
 * authorization stage: this file pins the AI wiring, not retrieval or RBAC rules.
 */
describe('SearchService — the embedding arm', () => {
  let service: SearchService;
  let intentResolver: { resolve: jest.Mock };
  let repository: {
    lexicalCandidates: jest.Mock;
    semanticCandidates: jest.Mock;
    identifierCandidates: jest.Mock;
    prefixCandidates: jest.Mock;
  };
  let gateway: { embed: jest.Mock };
  let permissions: { getEffectivePermissions: jest.Mock };
  let authorizer: { authorize: jest.Mock };
  // PHASE SEARCH-ENTITLEMENT: `availableSourceKeys` is the registry's tenancy-aware gate. This
  // file's fixtures register no external source, so the set is EMPTY by default — the strictest
  // honest default, and the block at the end of this file names the key it needs.
  let sources: {
    availableSourceKeys: jest.Mock;
    weightMultiplier: jest.Mock;
    authorize: jest.Mock;
    identifierSourceKeys: jest.Mock;
    // PHASE HR-SEARCH-5: the two source-owned capabilities this file's fixtures deliberately do NOT
    // exercise — no relevance policy and no identity claim, which is the honest default for sources that
    // are not HR's directory. With these, every search below behaves exactly as it did before the phase:
    // nothing is suppressed, nothing is grouped.
    suppressIrrelevant: jest.Mock;
    identify: jest.Mock;
    identityRepresentation: jest.Mock;
  };
  // PHASE SEARCH-14: `SearchResponseDto.intents` is now filled from the P-INTENT resolver, and this
  // file stubs that resolver EMPTY. Deliberate: this file is about the retrieval arms and the AI
  // wiring, so the resolver is kept out of its assertions. The resolver's own behaviour is pinned by
  // `intent-matching.spec.ts` and `intent-resolver.spec.ts`, and the response CONTRACT that the field
  // exists and is always an array is asserted by the committed correspondence acceptance suite.

  const embeddingResult = (output: number[]) => ({
    capability: 'EMBEDDING' as const,
    provider: 'OPENAI',
    model: 'text-embedding-3-small',
    output,
    metadata: { latencyMs: 1, configurationSource: 'DATABASE' as const },
  });

  beforeEach(() => {
    repository = {
      lexicalCandidates: jest.fn().mockResolvedValue([]),
      semanticCandidates: jest.fn().mockResolvedValue([]),
      identifierCandidates: jest.fn().mockResolvedValue([]),
      prefixCandidates: jest.fn().mockResolvedValue([]),
    };
    gateway = {
      embed: jest
        .fn()
        .mockResolvedValue(embeddingResult(new Array(EMBEDDING_DIMENSIONS).fill(0.1))),
    };
    permissions = { getEffectivePermissions: jest.fn().mockResolvedValue([]) };
    intentResolver = { resolve: jest.fn().mockResolvedValue([]) };
    authorizer = { authorize: jest.fn() };
    sources = {
      availableSourceKeys: jest.fn().mockResolvedValue(new Set<string>()),
      weightMultiplier: jest.fn(() => 1),
      authorize: jest.fn().mockResolvedValue(new Map()),
      // PHASE IDENTIFIER-HARDENING: no source in this block declares an identifier format, which is
      // the honest default — the constraint must be a no-op for a query that names a code when no
      // registered source claims it.
      identifierSourceKeys: jest.fn(() => []),
      // PHASE HR-SEARCH-5: this fixture's sources declare no relevance policy and no identity, so no
      // query is refused and no two cards are ever grouped. The strictest honest default: a capability
      // that is absent behaves exactly as the platform did before it existed.
      suppressIrrelevant: jest.fn(() => new Set<string>()),
      identify: jest.fn().mockResolvedValue(new Map()),
      identityRepresentation: jest.fn(() => null),
    };

    service = new SearchService(
      repository as unknown as SearchRepository,
      authorizer as unknown as SearchAuthorizer,
      permissions as unknown as PermissionSource,
      gateway as unknown as AIGatewayContract,
      sources as unknown as SearchSourceService,
      intentResolver as unknown as IntentResolverContract
    );

    RequestContextService.set({
      requestId: 'req-1',
      correlationId: 'corr-1',
      startTime: Date.now(),
      userId: 'user-1',
      tenantId: 'tenant-1',
    });
    // Spied rather than relying on `AsyncLocalStorage.enterWith` surviving the
    // beforeEach→it async boundary — `scope()` reads the context once, here.
    jest.spyOn(RequestContextService, 'get').mockReturnValue({
      requestId: 'req-1',
      correlationId: 'corr-1',
      startTime: Date.now(),
      userId: 'user-1',
      tenantId: 'tenant-1',
    });

    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    // The request store is re-`set` in every beforeEach, and each jest file runs
    // in its own worker — no cross-test leakage to clean up by hand.
    jest.restoreAllMocks();
  });

  const query = { q: 'مرخصی' } as { q: string };

  it('embeds the query through the AI GATEWAY and runs the semantic arm (HYBRID)', async () => {
    const response = await service.search('user-1', query);

    expect(gateway.embed).toHaveBeenCalledWith(expect.any(String), { moduleId: 'search' });
    expect(repository.lexicalCandidates).toHaveBeenCalledTimes(1);
    expect(repository.semanticCandidates).toHaveBeenCalledWith(
      new Array(EMBEDDING_DIMENSIONS).fill(0.1),
      'tenant-1',
      undefined
    );
    expect(response.mode).toBe(SEARCH_MODE.HYBRID);
    expect(response.degraded).toBe(false);
  });

  it('refuses a wrong-width vector: LEXICAL/degraded, semantic arm never runs (§20)', async () => {
    gateway.embed.mockResolvedValue(embeddingResult(new Array(EMBEDDING_DIMENSIONS - 1).fill(0.1)));

    const response = await service.search('user-1', query);

    expect(repository.semanticCandidates).not.toHaveBeenCalled();
    expect(response.mode).toBe(SEARCH_MODE.LEXICAL);
    expect(response.degraded).toBe(true);
  });

  it('serves LEXICAL/degraded when the AI execution FAILS — search never throws', async () => {
    // The gateway's classified errors (CONFIGURATION_ERROR, UNSUPPORTED_CAPABILITY,
    // upstream failures) all arrive here as rejections; the response degrades and
    // the reason never reaches the client.
    gateway.embed.mockRejectedValue(new Error('CONFIGURATION_ERROR'));

    const response = await service.search('user-1', query);

    expect(repository.lexicalCandidates).toHaveBeenCalledTimes(1);
    expect(repository.semanticCandidates).not.toHaveBeenCalled();
    expect(response.mode).toBe(SEARCH_MODE.LEXICAL);
    expect(response.degraded).toBe(true);
  });
});

/**
 * PHASE SEARCH-ENTITLEMENT: the SOURCE-AVAILABILITY GATE, at the QUERY PATH.
 *
 * `search-source.service.spec.ts` pins what the registry ANSWERS. This block pins the part
 * that makes the answer matter: that `assemble` consults it ONCE per search, and that a
 * candidate from a source the TENANCY is not entitled to is dropped BEFORE truncation, before
 * authorization, before paging and before the facet counts.
 *
 * The distinction that makes the last assertion worth writing: a source that was asked and then
 * filtered would still have cost a page slot, a candidate budget and — worst — a read of its own
 * rows on behalf of a tenancy that cannot open them. Nothing here is "hidden after the fact";
 * the row never enters the result set at all.
 */
describe('SearchService — the source-availability gate', () => {
  const LEAVE_SOURCE_KEY = 'hr.leave-request';

  let service: SearchService;
  let intentResolver: { resolve: jest.Mock };
  let repository: {
    lexicalCandidates: jest.Mock;
    semanticCandidates: jest.Mock;
    identifierCandidates: jest.Mock;
    prefixCandidates: jest.Mock;
  };
  let authorizer: { authorize: jest.Mock };
  let permissions: { getEffectivePermissions: jest.Mock };
  let gateway: { embed: jest.Mock };
  let sources: {
    availableSourceKeys: jest.Mock;
    weightMultiplier: jest.Mock;
    authorize: jest.Mock;
    identifierSourceKeys: jest.Mock;
    suppressIrrelevant: jest.Mock;
    identify: jest.Mock;
    identityRepresentation: jest.Mock;
  };

  /** An EXTERNAL candidate: the shape `search-ranking.ts` dispatches on. */
  const externalCandidate = (sourceKey: string, sourceId: string, score: number) => ({
    sourceType: 'EXTERNAL' as const,
    sourceKey,
    sourceId,
    tenantId: 'tenant-1',
    score,
  });

  /** A platform candidate: `sourceKey` is `''` and it never consults an external source. */
  const platformCandidate = (sourceId: string, score: number) => ({
    sourceType: 'TICKET' as const,
    sourceKey: '',
    sourceId,
    tenantId: 'tenant-1',
    score,
  });

  beforeEach(() => {
    repository = {
      // The state the brief describes: the index HOLDS a leave-request row, and the lexical arm
      // retrieves it for a tenancy that may not be entitled to open it.
      lexicalCandidates: jest
        .fn()
        .mockResolvedValue([externalCandidate(LEAVE_SOURCE_KEY, 'req-1', 0.9)]),
      semanticCandidates: jest.fn().mockResolvedValue([]),
      identifierCandidates: jest.fn().mockResolvedValue([]),
      prefixCandidates: jest.fn().mockResolvedValue([]),
    };
    authorizer = { authorize: jest.fn().mockResolvedValue(new Map()) };
    permissions = { getEffectivePermissions: jest.fn().mockResolvedValue([]) };
    intentResolver = { resolve: jest.fn().mockResolvedValue([]) };
    gateway = {
      embed: jest.fn().mockResolvedValue({ output: new Array(EMBEDDING_DIMENSIONS).fill(0.1) }),
    };
    sources = {
      availableSourceKeys: jest.fn().mockResolvedValue(new Set([LEAVE_SOURCE_KEY])),
      weightMultiplier: jest.fn(() => 1),
      authorize: jest.fn().mockResolvedValue(new Map()),
      // The source DOES carry an employee code (`identifierFormats: ['hr-code']` in production). The
      // queries in this block name no code, so the constraint stays inert here — and the identifier
      // describe at the end of this file is where a query that does is measured.
      identifierSourceKeys: jest.fn(() => [LEAVE_SOURCE_KEY]),
      suppressIrrelevant: jest.fn(() => new Set<string>()),
      identify: jest.fn().mockResolvedValue(new Map()),
      identityRepresentation: jest.fn(() => null),
    };

    service = new SearchService(
      repository as unknown as SearchRepository,
      authorizer as unknown as SearchAuthorizer,
      permissions as unknown as PermissionSource,
      gateway as unknown as AIGatewayContract,
      sources as unknown as SearchSourceService,
      intentResolver as unknown as IntentResolverContract
    );

    jest.spyOn(RequestContextService, 'get').mockReturnValue({
      requestId: 'req-1',
      correlationId: 'corr-1',
      startTime: Date.now(),
      userId: 'user-1',
      tenantId: 'tenant-1',
    });
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => jest.restoreAllMocks());
  it('drops a candidate from a source the TENANCY is not entitled to — and never asks it', async () => {
    sources.availableSourceKeys.mockResolvedValue(new Set<string>());

    const response = await service.search('user-1', { q: 'مرخصی' } as { q: string });

    // Nothing surfaced, and nothing was inserted to hide: the candidate left the MERGED set,
    // so it spent no page slot and no place in the facet counts.
    expect(response.results).toEqual([]);
    expect(response.sourceCounts).toEqual({});

    // No ranking weight was resolved for it — the gate answers `null`, which is the merge step's
    // own EXCLUDE — and no adapter was asked to re-read its rows on the tenancy's behalf.
    expect(sources.weightMultiplier).not.toHaveBeenCalled();
    // The request dies at the merge step, so the authorization stage is not reached at all.
    expect(sources.authorize).not.toHaveBeenCalled();
  });

  it('authorizes an ENTITLED source exactly as before — the gate is not a blanket suppression', async () => {
    const response = await service.search('user-1', { q: 'مرخصی' } as { q: string });

    // The stub returns no entries, so an empty result here is the stub's answer, not a leak.
    expect(response.results).toEqual([]);
    expect(sources.weightMultiplier).toHaveBeenCalledWith(LEAVE_SOURCE_KEY);
    expect(sources.authorize).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'user-1', tenantId: 'tenant-1', permissions: [] }),
      [{ sourceKey: LEAVE_SOURCE_KEY, entityId: 'req-1' }]
    );
  });

  it('resolves availability ONCE per search, whatever the candidate count', async () => {
    await service.search('user-1', { q: 'مرخصی' } as { q: string });

    // One resolution per REQUEST — not per candidate, and not per source kind. The registry is
    // what bounds the DECISIONS (one per declared requirement).
    expect(sources.availableSourceKeys).toHaveBeenCalledTimes(1);
  });

  it('leaves PLATFORM sources untouched while an unavailable external source is suppressed', async () => {
    repository.lexicalCandidates.mockResolvedValue([
      externalCandidate(LEAVE_SOURCE_KEY, 'req-1', 0.9),
      platformCandidate('ticket-1', 0.8),
    ]);
    sources.availableSourceKeys.mockResolvedValue(new Set<string>());

    await service.search('user-1', { q: 'مرخصی' } as { q: string });

    // The suppression is scoped to the external candidate: the platform's own candidate still
    // reaches the authorizer, so one tenant's unprovisioned module cannot take the rest of
    // Global Search down with it.
    expect(authorizer.authorize).toHaveBeenCalledWith(expect.anything(), [
      { sourceType: 'TICKET', sourceId: 'ticket-1' },
    ]);

    // And the external batch is EMPTY: the request survives on the platform candidate, but the
    // suppressed source contributes nothing to it — its adapter is asked about zero rows, so the
    // gate costs the unprovisioned tenancy no adapter work as well as no result.
    expect(sources.authorize).toHaveBeenCalledWith(expect.anything(), []);
    expect(sources.weightMultiplier).not.toHaveBeenCalledWith(LEAVE_SOURCE_KEY);
  });

  /**
   * PHASE HR-SEARCH-5: THE SOURCE-OWNED REFUSAL, at the orchestration boundary.
   *
   * A source may refuse a query it cannot answer — the directory holds no fact about pay, so a
   * compensation question is not its business. What is pinned HERE is that the refusal is TOTAL and
   * contained: folded into the same `null` the entitlement gate already produces, so the refused source
   * contributes no result, no count, no merged slot and no adapter work, while every other source keeps
   * behaving exactly as before.
   */
  it('lets a source REFUSE the query: no result, no count, and no adapter call', async () => {
    repository.lexicalCandidates.mockResolvedValue([
      externalCandidate(LEAVE_SOURCE_KEY, 'req-1', 0.9),
      platformCandidate('ticket-1', 0.8),
    ]);
    sources.suppressIrrelevant.mockReturnValue(new Set([LEAVE_SOURCE_KEY]));

    await service.search('user-1', { q: 'حقوق کارکنان' } as { q: string });

    // Asked ONCE per search, with the NORMALIZED query the retrieval arms themselves searched with.
    expect(sources.suppressIrrelevant).toHaveBeenCalledTimes(1);
    expect(sources.suppressIrrelevant).toHaveBeenCalledWith('حقوق کارکنان');

    // The refused source's candidate never reaches the merge, so it is not counted and cannot take a page
    // slot from a source that HAS answered...
    expect(sources.weightMultiplier).not.toHaveBeenCalledWith(LEAVE_SOURCE_KEY);
    // ...and its adapter is handed an EMPTY id list: a refusal must not become a way for a source to learn
    // which rows about it exist, which is why this runs BEFORE authorization rather than after it.
    expect(sources.authorize).toHaveBeenCalledWith(expect.anything(), []);
  });

  /**
   * PHASE HR-SEARCH-5: ONE CARD FOR ONE PERSON.
   *
   * The defect measured: a person linked between Core `USER` and an HR personnel record produced TWO cards.
   * The fixtures here are that shape, and what is pinned is the contract of the fix — one card, every count
   * agreeing with it, the source's declared role deciding a tie it is entitled to decide, and the internal
   * grouping key never reaching the response.
   */
  const linkedPair = (recordScore: number, accountScore: number) => {
    const identity = deriveSearchResultIdentity(
      SEARCH_RESULT_IDENTITY_PERSON_ACCOUNT,
      'tenant-1',
      'acct-1'
    );

    repository.lexicalCandidates.mockResolvedValue([
      {
        sourceType: 'USER' as const,
        sourceKey: '',
        sourceId: 'acct-1',
        tenantId: 'tenant-1',
        score: accountScore,
      },
      externalCandidate(LEAVE_SOURCE_KEY, 'emp-1', recordScore),
    ]);
    sources.availableSourceKeys.mockResolvedValue(new Set([LEAVE_SOURCE_KEY]));
    sources.authorize.mockResolvedValue(
      new Map([
        [
          externalCandidateKey(LEAVE_SOURCE_KEY, 'emp-1'),
          {
            sourceType: 'EXTERNAL' as const,
            sourceKey: LEAVE_SOURCE_KEY,
            sourceId: 'emp-1',
            title: 'مهسا رضایی',
            snippetFields: ['کارشناس حسابداری'],
            timestamp: new Date('2026-08-03T08:12:00.000Z'),
            navigation: { href: '/home/hr/employees/emp-1' },
          },
        ],
      ])
    );
    sources.identify.mockResolvedValue(
      new Map([[externalCandidateKey(LEAVE_SOURCE_KEY, 'emp-1'), identity]])
    );
    authorizer.authorize.mockResolvedValue(
      new Map([
        [
          'USER:acct-1',
          {
            sourceType: 'USER' as const,
            sourceId: 'acct-1',
            title: 'مهسا رضایی',
            snippetFields: ['کارشناس حسابداری'],
            timestamp: new Date('2026-08-03T08:12:00.000Z'),
            navigation: { href: '/home/users/acct-1' },
            resultIdentity: identity,
          },
        ],
      ])
    );

    return identity;
  };

  it('collapses a linked person’s two cards into ONE, and keeps every count consistent with it', async () => {
    const identity = linkedPair(0.7, 0.7);

    const response = await service.search('user-1', { q: 'مهسا رضایی' } as { q: string });

    expect(response.results).toHaveLength(1);
    expect(response.count).toBe(1);
    // `hasMore` is computed AFTER composition, so it can never advertise a card that cannot be shown.
    expect(response.hasMore).toBe(false);
    expect(response.sourceCounts).toEqual({ USER: 1 });

    // The identity is an INTERNAL comparison key: it is not a field of any result, and it cannot appear in
    // the serialized response by any path.
    expect(Object.keys(response.results[0])).not.toContain('resultIdentity');
    expect(JSON.stringify(response)).not.toContain(identity.value);
  });

  it('lets the DECLARED representative role decide a tie, so the richer card is the one kept', async () => {
    // Same scores, and now the directory declares `RECORD` while the account is `ACCOUNT`: the personnel
    // record survives, because a record ABOUT a person beats the person's login.
    linkedPair(0.7, 0.7);
    sources.identityRepresentation.mockReturnValue('RECORD');

    const response = await service.search('user-1', { q: 'مهسا رضایی' } as { q: string });

    expect(response.results).toHaveLength(1);
    expect(response.results[0].sourceKey).toBe(LEAVE_SOURCE_KEY);
    expect(response.sourceCounts).toEqual({ EXTERNAL: 1 });
    // The role is READ from the source's own declaration, never inferred here.
    expect(sources.identityRepresentation).toHaveBeenCalledWith(LEAVE_SOURCE_KEY);
  });

  it('leaves two DIFFERENT subjects as two cards — composition is not a general deduplication', async () => {
    linkedPair(0.7, 0.7);
    sources.identify.mockResolvedValue(
      new Map([
        [
          externalCandidateKey(LEAVE_SOURCE_KEY, 'emp-1'),
          deriveSearchResultIdentity(SEARCH_RESULT_IDENTITY_PERSON_ACCOUNT, 'tenant-1', 'acct-2'),
        ],
      ])
    );

    const response = await service.search('user-1', { q: 'مهسا رضایی' } as { q: string });

    expect(response.count).toBe(2);
    expect(response.sourceCounts).toEqual({ USER: 1, EXTERNAL: 1 });
  });
});

/**
 * THE EXACT-IDENTIFIER ARM at the orchestration boundary: what `search()` asks for, and what it does
 * when the answer is missing.
 *
 * The retrieval behaviour itself (which rows the phrase query returns, and that `E-10420` does not
 * match `E-1042`) is PostgreSQL's, and is measured in `test/persian-record-quality.e2e-spec.ts`
 * against a real cluster. What is pinned HERE is the wiring that decides whether the arm runs at all,
 * that its rows are counted as LEXICAL evidence, and that its failure cannot take a search down.
 */
describe('SearchService — the exact-identifier arm', () => {
  let service: SearchService;
  let intentResolver: { resolve: jest.Mock };
  let repository: {
    lexicalCandidates: jest.Mock;
    identifierCandidates: jest.Mock;
    semanticCandidates: jest.Mock;
    prefixCandidates: jest.Mock;
  };
  let authorizer: { authorize: jest.Mock };
  let permissions: { getEffectivePermissions: jest.Mock };
  let gateway: { embed: jest.Mock };
  let sources: {
    availableSourceKeys: jest.Mock;
    weightMultiplier: jest.Mock;
    authorize: jest.Mock;
    identifierSourceKeys: jest.Mock;
    suppressIrrelevant: jest.Mock;
    identify: jest.Mock;
    identityRepresentation: jest.Mock;
  };

  /** A platform candidate, in the shape the identifier arm returns it. */
  const ticketCandidate = (score: number) => ({
    sourceType: 'TICKET' as const,
    sourceKey: '',
    sourceId: 'ticket-1',
    tenantId: 'tenant-1',
    score,
  });

  /** What the authorizer returns for an authorized row: the authoritative text and its link. */
  const authorizedTicket = () =>
    new Map([
      [
        'TICKET:ticket-1',
        {
          sourceId: 'ticket-1',
          title: 'TK-ABCDEFGHJK — پیگیری',
          snippetFields: ['TK-ABCDEFGHJK'],
          timestamp: new Date('2026-01-01T00:00:00.000Z'),
          navigation: { href: '/support/tickets/ticket-1' },
        },
      ],
    ]);

  beforeEach(() => {
    repository = {
      lexicalCandidates: jest.fn().mockResolvedValue([]),
      identifierCandidates: jest.fn().mockResolvedValue([]),
      semanticCandidates: jest.fn().mockResolvedValue([]),
      prefixCandidates: jest.fn().mockResolvedValue([]),
    };
    authorizer = { authorize: jest.fn().mockResolvedValue(new Map()) };
    permissions = { getEffectivePermissions: jest.fn().mockResolvedValue([]) };
    intentResolver = { resolve: jest.fn().mockResolvedValue([]) };
    gateway = {
      embed: jest.fn().mockResolvedValue({ output: new Array(EMBEDDING_DIMENSIONS).fill(0.1) }),
    };
    sources = {
      availableSourceKeys: jest.fn().mockResolvedValue(new Set<string>()),
      weightMultiplier: jest.fn(() => 1),
      authorize: jest.fn().mockResolvedValue(new Map()),
      // `hr.leave-request` declares `identifierFormats: ['hr-code']`, so `hr-code` is the one format
      // whose namespace the platform can constrain in this fixture. A format nobody declared resolves
      // to NO namespace, which is asserted below.
      identifierSourceKeys: jest.fn((format: string) =>
        format === 'hr-code' ? ['hr.leave-request'] : []
      ),
      // PHASE HR-SEARCH-5: no relevance policy and no identity in this block either, so the identifier
      // asserts below are unaffected: nothing is refused and nothing is ever merged.
      suppressIrrelevant: jest.fn(() => new Set<string>()),
      identify: jest.fn().mockResolvedValue(new Map()),
      identityRepresentation: jest.fn(() => null),
    };

    service = new SearchService(
      repository as unknown as SearchRepository,
      authorizer as unknown as SearchAuthorizer,
      permissions as unknown as PermissionSource,
      gateway as unknown as AIGatewayContract,
      sources as unknown as SearchSourceService,
      intentResolver as unknown as IntentResolverContract
    );

    jest.spyOn(RequestContextService, 'get').mockReturnValue({
      requestId: 'req-1',
      correlationId: 'corr-1',
      startTime: Date.now(),
      userId: 'user-1',
      tenantId: 'tenant-1',
    });
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => jest.restoreAllMocks());

  it('asks the identifier arm for the CODE, extracted from the raw query, and nothing else', async () => {
    await service.search('user-1', { q: 'کد پرسنلی E-1042' } as { q: string });

    // `e 1042` — the normalized tokens the index stored — NOT the raw query, and NOT the two
    // describing words, which stay with the token arm exactly as they were.
    expect(repository.identifierCandidates).toHaveBeenCalledWith(['e 1042'], 'tenant-1', undefined);
    // The general arm still receives the whole normalized query, unchanged.
    expect(repository.lexicalCandidates).toHaveBeenCalledWith(
      'کد پرسنلی e 1042',
      'tenant-1',
      undefined
    );
  });

  it('does not run the arm — no statement, no cost — when the query names no code', async () => {
    await service.search('user-1', { q: 'مرخصی استحقاقی' } as { q: string });

    expect(repository.identifierCandidates).not.toHaveBeenCalled();
  });

  it('reports an identifier hit as LEXICAL evidence, at the identifier arm own score', async () => {
    repository.identifierCandidates.mockResolvedValue([ticketCandidate(IDENTIFIER_MATCH_SCORE)]);
    authorizer.authorize.mockResolvedValue(authorizedTicket());

    const response = await service.search('user-1', { q: 'کد E-1042' } as { q: string });

    expect(response.results).toHaveLength(1);
    expect(response.results[0].matchedBy).toEqual({ lexical: true, semantic: false });
    // PRIMARY source weight × the lexical share of the hybrid score: the same formula every other
    // lexical hit goes through, fed by the identifier arm's own evidence.
    expect(response.results[0].score).toBe(LEXICAL_WEIGHT * PRIMARY_SOURCE_WEIGHT);
  });

  it('does NOT bypass authorization: an identifier hit the authorizer refuses is not a result', async () => {
    repository.identifierCandidates.mockResolvedValue([ticketCandidate(IDENTIFIER_MATCH_SCORE)]);
    authorizer.authorize.mockResolvedValue(new Map());

    const response = await service.search('user-1', { q: 'کد E-1042' } as { q: string });

    expect(response.results).toEqual([]);
    // Retrieved, offered to the authorizer, refused — an extraction is a hint, not a permission.
    expect(authorizer.authorize).toHaveBeenCalledWith(expect.anything(), [
      { sourceType: 'TICKET', sourceId: 'ticket-1' },
    ]);
  });

  it('degrades to the token arm when the identifier statement FAILS — search never throws', async () => {
    repository.identifierCandidates.mockRejectedValue(
      new Error('canceling statement due to statement timeout')
    );
    repository.lexicalCandidates.mockResolvedValue([ticketCandidate(0.4)]);
    authorizer.authorize.mockResolvedValue(authorizedTicket());

    const response = await service.search('user-1', { q: 'کد E-1042' } as { q: string });

    expect(response.results).toHaveLength(1);
    expect(response.results[0].matchedBy.lexical).toBe(true);
    // NOT marked degraded: `degraded` is the SEMANTIC arm's contract, and a missing extra lexical
    // path is not a degraded search.
    expect(response.degraded).toBe(false);
    expect(response.mode).toBe(SEARCH_MODE.HYBRID);
  });

  /**
   * THE IDENTIFIER CONSTRAINT AT THE ORCHESTRATION BOUNDARY (Phase IDENTIFIER-HARDENING).
   *
   * What a USER sees is measured against the real cluster in
   * `test/persian-record-quality.e2e-spec.ts`; what is pinned HERE is the arbiter — which candidates
   * the constraint removes, which it must keep, and what it does when the identifier arm fails.
   */
  describe('the identifier constraint on the namespace that carries the code', () => {
    const LEAVE_SOURCE_KEY = 'hr.leave-request';

    /** An HR leave-request candidate: EXTERNAL, and inside the namespace `hr-code` owns. */
    const leaveCandidate = (sourceId: string, score: number) => ({
      sourceType: 'EXTERNAL' as const,
      sourceKey: LEAVE_SOURCE_KEY,
      sourceId,
      tenantId: 'tenant-1',
      score,
    });

    /** The authoritative answers for both sources, in the shape `assemble` reads. */
    const authorizedRows = () =>
      new Map<string, unknown>([
        [
          `EXTERNAL:${LEAVE_SOURCE_KEY}:leave-1`,
          {
            sourceId: 'leave-1',
            title: 'E-2001 — مرخصی استحقاقی',
            snippetFields: ['مرخصی استحقاقی'],
            timestamp: new Date('2026-01-01T00:00:00.000Z'),
            navigation: { href: '/home/hr/leave' },
          },
        ],
        [
          'TICKET:ticket-1',
          {
            sourceId: 'ticket-1',
            title: 'TK-ABCDEFGHJK — پیگیری',
            snippetFields: ['TK-ABCDEFGHJK'],
            timestamp: new Date('2026-01-01T00:00:00.000Z'),
            navigation: { href: '/support/tickets/ticket-1' },
          },
        ],
      ]);

    /**
     * Answers "yes" for every row, through BOTH dispatch paths.
     *
     * They are two different objects on purpose: platform rows go to `SearchAuthorizer` and EXTERNAL
     * rows to their OWNING source through the registry, so an external row authorized by the wrong
     * mock would silently never arrive — a false green rather than a red.
     */
    const authorizeEverywhere = () => {
      authorizer.authorize.mockResolvedValue(authorizedRows());
      sources.authorize.mockResolvedValue(authorizedRows());
    };

    it('suppresses a row in the code’s OWN namespace that the identifier arm did not return', async () => {
      // THE DEFECT IN MINIATURE. The query names `E-9999`, the identifier arm finds nothing, and the
      // vector arm likes another employee's leave request. It must not reach the caller.
      //
      // THE SOURCE IS AVAILABLE AND ENTITLED in this test, on purpose: otherwise the empty result
      // would be the entitlement gate's doing and would prove nothing about the constraint.
      sources.availableSourceKeys.mockResolvedValue(new Set([LEAVE_SOURCE_KEY]));
      repository.identifierCandidates.mockResolvedValue([]);
      repository.semanticCandidates.mockResolvedValue([leaveCandidate('leave-1', 0.92)]);
      authorizeEverywhere();

      const response = await service.search('user-1', {
        q: 'E-9999 مرخصی استحقاقی',
      } as { q: string });

      // The arm DID retrieve it and the gate DID admit the source — the row is removed by the
      // identifier constraint, before the merge.
      expect(repository.semanticCandidates).toHaveBeenCalled();
      expect(sources.availableSourceKeys).toHaveBeenCalled();
      expect(response.results).toEqual([]);
      // Not a pagination or count leak either: the suppressed candidate contributes to nothing.
      expect(response.count).toBe(0);
      expect(response.sourceCounts).toEqual({});
    });

    it('keeps the rows the identifier arm DID return, with every score they earned', async () => {
      sources.availableSourceKeys.mockResolvedValue(new Set([LEAVE_SOURCE_KEY]));
      repository.identifierCandidates.mockResolvedValue([
        leaveCandidate('leave-1', IDENTIFIER_MATCH_SCORE),
      ]);
      repository.semanticCandidates.mockResolvedValue([leaveCandidate('leave-1', 0.9)]);
      authorizeEverywhere();

      const response = await service.search('user-1', { q: 'کد پرسنلی E-2001' } as { q: string });

      expect(response.results).toHaveLength(1);
      // BOTH arms found it, so both scores are kept — the constraint removes candidates, it does not
      // rewrite the hybrid formula.
      expect(response.results[0].matchedBy).toEqual({ lexical: true, semantic: true });
      expect(response.results[0].score).toBeGreaterThan(
        LEXICAL_WEIGHT * IDENTIFIER_MATCH_SCORE * PRIMARY_SOURCE_WEIGHT
      );
    });

    it('does not touch a source OUTSIDE the code’s namespace', async () => {
      repository.identifierCandidates.mockResolvedValue([]);
      repository.semanticCandidates.mockResolvedValue([ticketCandidate(0.9)]);
      authorizeEverywhere();

      const response = await service.search('user-1', { q: 'E-9999' } as { q: string });

      // A ticket is not an employee record: `hr-code` says nothing about the TICKET namespace, so the
      // ticket keeps its place. This is the assertion that the rule is NOT "a code means no semantics".
      expect(response.results.map((result) => result.sourceType)).toEqual(['TICKET']);
    });

    it('constrains NOTHING when no registered source declared the format', async () => {
      sources.availableSourceKeys.mockResolvedValue(new Set([LEAVE_SOURCE_KEY]));
      sources.identifierSourceKeys.mockReturnValue([]);
      repository.identifierCandidates.mockResolvedValue([]);
      repository.semanticCandidates.mockResolvedValue([leaveCandidate('leave-1', 0.92)]);
      authorizeEverywhere();

      const response = await service.search('user-1', { q: 'E-9999' } as { q: string });

      // Nothing declared the format, so there is no namespace to constrain — and no source may be
      // suppressed on a format it never claimed.
      expect(response.results.map((result) => result.sourceId)).toEqual(['leave-1']);
    });

    it('fails CLOSED when the identifier statement fails: the namespace is emptied, not filled', async () => {
      sources.availableSourceKeys.mockResolvedValue(new Set([LEAVE_SOURCE_KEY]));
      repository.identifierCandidates.mockRejectedValue(new Error('statement timeout'));
      repository.lexicalCandidates.mockResolvedValue([leaveCandidate('leave-1', 0.9)]);
      authorizeEverywhere();

      const response = await service.search('user-1', { q: 'کد پرسنلی E-2001' } as { q: string });

      // The TOKEN arm had found that row. The code could not be verified, and a code that cannot be
      // verified must not be answered with a plausible stranger.
      expect(response.results).toEqual([]);
      // Still a working search, and not marked degraded: the SEMANTIC arm ran; only the extra lexical
      // path was unavailable.
      expect(response.degraded).toBe(false);
      expect(response.mode).toBe(SEARCH_MODE.HYBRID);
    });
  });
});
