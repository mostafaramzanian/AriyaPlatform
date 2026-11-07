import { SearchSourceService } from './search-source.service';
import {
  SEARCH_SOURCE_RELEVANCE,
  SearchSourceRegistrationError,
  externalCandidateKey,
} from './search-source.contract';
import {
  SEARCH_RESULT_IDENTITY_PERSON_ACCOUNT,
  deriveSearchResultIdentity,
} from './result-identity';
import type { EntitlementPort } from '../entitlement/entitlement.contract';
import {
  SearchDocumentWriter,
  type IndexableSearchDocument,
  type SearchWriteResult,
} from './search-document.writer';
import { buildSearchText } from '../../search/persian-normalize';
import { OPTIONAL_SOURCE_WEIGHT, PRIMARY_SOURCE_WEIGHT } from '../../search/search.constants';

/**
 * Phase P-SEARCH-SOURCE: the registry, the ingestion boundary and the
 * query-time authorization dispatcher, pinned against a STUB writer.
 *
 * The writer is the one seam replaced here — everything above it (validation,
 * normalization, grouping, fail-closed semantics, route composition) is the real
 * implementation. The stub records what would be persisted and mirrors the real
 * writer's blank-skip rule, so these tests stay free of Postgres while still
 * asserting the EXACT rows the boundary would write.
 */

interface RecordedWrite {
  beginPasses: number;
  batches: IndexableSearchDocument[][];
  removals: Array<{ sourceType: string; sourceKey: string; sourceIds: string[] }>;
}

function stubWriter(): { writer: SearchDocumentWriter; record: RecordedWrite } {
  const record: RecordedWrite = { beginPasses: 0, batches: [], removals: [] };

  const writer = {
    beginPass(): void {
      record.beginPasses += 1;
    },
    async write(documents: readonly IndexableSearchDocument[]): Promise<SearchWriteResult> {
      record.batches.push([...documents]);
      const writable = documents.filter((document) => document.searchText.length > 0);
      return { written: writable.length, embedded: 0 };
    },
    async remove(
      sourceType: string,
      sourceKey: string,
      sourceIds: readonly string[]
    ): Promise<number> {
      record.removals.push({ sourceType, sourceKey, sourceIds: [...sourceIds] });
      return sourceIds.length;
    },
  } as unknown as SearchDocumentWriter;

  return { writer, record };
}

/**
 * The registry's ENTITLEMENT dependency, doubled.
 *
 * PHASE SEARCH-ENTITLEMENT gave `SearchSourceService` a second constructor argument — the
 * platform's `ENTITLEMENT_PORT`, the same seam a route's `ModuleGuard` and the intent
 * availability stage consult. Every test ABOVE the `source availability` block pins the
 * registry, the ingestion boundary and the authorization dispatcher, none of which depends
 * on an entitlement decision, so this default answers `ok: true` and RECORDS the questions
 * it was asked: the port is never consulted for a descriptor that declared no requirement,
 * and the block below is where a refusal is exercised deliberately rather than by accident.
 */
function stubEntitlement(): {
  port: EntitlementPort;
  asked: Array<{ moduleId: string; featureId?: string }>;
} {
  const asked: Array<{ moduleId: string; featureId?: string }> = [];

  const port = {
    decide: async (input: { moduleId: string; featureId?: string }) => {
      asked.push({ ...input });
      return { ok: true } as const;
    },
  } as unknown as EntitlementPort;

  return { port, asked };
}

const descriptor = (over: Partial<Record<string, unknown>> = {}) => ({
  key: 'test.source',
  ownerModuleId: 'test',
  weightClass: 'PRIMARY' as const,
  routeTemplate: '/home/test/:id',
  ...over,
});

const record = (entityId: string, over: Record<string, unknown> = {}) => ({
  entityId,
  tenantId: 'tenant-a',
  searchContent: ['PO-1', 'سند'],
  sourceUpdatedAt: new Date('2026-01-01T00:00:00.000Z'),
  ...over,
});

describe('SearchSourceService', () => {
  describe('registration', () => {
    it('accepts a valid adapter and lists its descriptor', () => {
      const { writer } = stubWriter();
      const service = new SearchSourceService(writer, stubEntitlement().port);

      const handle = service.register({
        descriptor: descriptor(),
        authorize: async () => ({ entries: [] }),
      });

      expect(handle.descriptor.key).toBe('test.source');
      expect(service.list()).toEqual([handle.descriptor]);
    });

    it('rejects a duplicate key with SOURCE_DUPLICATE', () => {
      const { writer } = stubWriter();
      const service = new SearchSourceService(writer, stubEntitlement().port);
      const adapter = { descriptor: descriptor(), authorize: async () => ({ entries: [] }) };

      service.register(adapter);

      expect(() => service.register({ ...adapter })).toThrow(SearchSourceRegistrationError);
      try {
        service.register({ ...adapter });
      } catch (error) {
        expect((error as SearchSourceRegistrationError).code).toBe('SOURCE_DUPLICATE');
      }
    });

    it.each([
      ['SOURCE_KEY_INVALID', { key: 'BAD KEY' }],
      ['SOURCE_OWNER_INVALID', { ownerModuleId: 'Bad_Owner' }],
      ['SOURCE_WEIGHT_CLASS_INVALID', { weightClass: 'HIGHEST' }],
      ['SOURCE_ROUTE_TEMPLATE_INVALID', { routeTemplate: 'https://evil.example' }],
      // PHASE IDENTIFIER-HARDENING: a format the platform never emits must be refused AT
      // COMPOSITION, because a silently-ignored declaration would leave the source unconstrained
      // while looking correct in review.
      ['SOURCE_IDENTIFIER_FORMATS_INVALID', { identifierFormats: ['employee-number'] }],
    ] as const)('rejects a malformed descriptor with %s', (code, patch) => {
      const { writer } = stubWriter();
      const service = new SearchSourceService(writer, stubEntitlement().port);

      try {
        service.register({
          descriptor: descriptor(patch),
          authorize: async () => ({ entries: [] }),
        });
        throw new Error('registration should have thrown');
      } catch (error) {
        expect((error as SearchSourceRegistrationError).code).toBe(code);
      }
    });

    it('rejects an adapter without a callable authorize — at composition, not first search', () => {
      const { writer } = stubWriter();
      const service = new SearchSourceService(writer, stubEntitlement().port);

      expect(() => service.register({ descriptor: descriptor() } as never)).toThrow(
        SearchSourceRegistrationError
      );
      expect(service.list()).toEqual([]);
    });
  });

  describe('identifier namespaces', () => {
    /**
     * WHICH SOURCES A RECOGNISED IDENTIFIER MAY CONSTRAIN.
     *
     * The query path asks this ONCE per search, and only when the query named a code. It is a read of
     * the registry's own in-memory descriptors — no statement, no adapter call — so what matters here
     * is that it answers from DECLARATIONS and never guesses.
     */
    const setup = () => {
      const { writer } = stubWriter();
      const service = new SearchSourceService(writer, stubEntitlement().port);
      const add = (key: string, over: Partial<Record<string, unknown>> = {}) =>
        service.register({
          descriptor: descriptor({ key, ...over }),
          authorize: async () => ({ entries: [] }),
        });

      return { service, add };
    };

    it('returns the keys that DECLARED the format, and only those', () => {
      const { service, add } = setup();
      add('hr.leave-request', { identifierFormats: ['hr-code'] });
      add('commerce.purchase-document');
      add('support.ticket', { identifierFormats: ['ticket-tracking-number'] });

      expect(service.identifierSourceKeys('hr-code')).toEqual(['hr.leave-request']);
      expect(service.identifierSourceKeys('ticket-tracking-number')).toEqual(['support.ticket']);
    });

    it('returns an EMPTY list when nothing declared the format', () => {
      const { service, add } = setup();
      add('commerce.purchase-document');

      // No declaration, no namespace — and therefore no suppression on a source's behalf.
      expect(service.identifierSourceKeys('hr-code')).toEqual([]);
    });

    it('returns an empty list for an empty registry', () => {
      const { service } = setup();

      expect(service.identifierSourceKeys('hr-code')).toEqual([]);
    });

    it('lists every declaring source, so two owners of one format stay apart', () => {
      const { service, add } = setup();
      add('hr.leave-request', { identifierFormats: ['hr-code'] });
      add('hr.mission', { identifierFormats: ['hr-code'] });

      expect(service.identifierSourceKeys('hr-code')).toEqual(['hr.leave-request', 'hr.mission']);
    });
  });

  describe('weight resolution', () => {
    it('maps the declared class to the platform EXISTING constants', () => {
      const { writer } = stubWriter();
      const service = new SearchSourceService(writer, stubEntitlement().port);

      service.register({
        descriptor: descriptor({ key: 'test.primary', weightClass: 'PRIMARY' }),
        authorize: async () => ({ entries: [] }),
      });
      service.register({
        descriptor: descriptor({ key: 'test.supporting', weightClass: 'SUPPORTING' }),
        authorize: async () => ({ entries: [] }),
      });

      expect(service.weightMultiplier('test.primary')).toBe(PRIMARY_SOURCE_WEIGHT);
      expect(service.weightMultiplier('test.supporting')).toBe(OPTIONAL_SOURCE_WEIGHT);
      // Unregistered key → null, which the ranking step treats as EXCLUDE.
      expect(service.weightMultiplier('test.unknown')).toBeNull();
    });
  });

  describe('projection (ingestion boundary)', () => {
    const setup = () => {
      const { writer, record } = stubWriter();
      const service = new SearchSourceService(writer, stubEntitlement().port);
      const handle = service.register({
        descriptor: descriptor(),
        authorize: async () => ({ entries: [] }),
      });
      return { service, handle, record };
    };

    it('writes EXTERNAL rows keyed by the REGISTERED source, normalized by the platform pipeline', async () => {
      const { handle, record: record$ } = setup();
      const content = ['PO-2026-0001', 'سند خرید'];
      const sourceUpdatedAt = new Date('2026-02-02T00:00:00.000Z');

      const result = await handle.project([
        { entityId: 'doc-1', tenantId: 'tenant-a', searchContent: content, sourceUpdatedAt },
      ]);

      expect(result).toEqual({ status: 'indexed', indexed: 1, embedded: 0, skipped: [] });
      expect(record$.beginPasses).toBe(1);
      expect(record$.batches).toHaveLength(1);

      const [row] = record$.batches[0];
      expect(row).toEqual({
        sourceType: 'EXTERNAL',
        sourceKey: 'test.source',
        sourceId: 'doc-1',
        tenantId: 'tenant-a',
        // The SAME normalization the platform's own indexer uses — not a second one.
        searchText: buildSearchText(content),
        sourceUpdatedAt,
      });
    });

    it('reports blank-normalizing content as skipped and does not write it', async () => {
      const { handle, record: record$ } = setup();

      const result = await handle.project([record('blank', { searchContent: ['!!!', '‌‌'] })]);

      expect(result).toEqual({
        status: 'indexed',
        indexed: 0,
        embedded: 0,
        skipped: ['blank'],
      });
      // beginPass still ran (it is a pass), but the blank row never reached
      // persistence — the writer received an empty batch.
      expect(record$.beginPasses).toBe(1);
      expect(record$.batches).toHaveLength(1);
      expect(record$.batches[0]).toHaveLength(0);
    });

    it.each([
      ['PROJECTION_SHAPE_INVALID', { secret: 'x' }],
      ['PROJECTION_ENTITY_ID_INVALID', { entityId: 'has space' }],
      ['PROJECTION_TENANT_INVALID', { tenantId: '' }],
      ['PROJECTION_CONTENT_INVALID', { searchContent: [] }],
      ['PROJECTION_TIMESTAMP_INVALID', { sourceUpdatedAt: 'now' }],
    ] as const)('rejects an invalid record with %s and writes NOTHING', async (code, patch) => {
      const { handle, record: record$ } = setup();

      const result = await handle.project([record('doc-1'), record('doc-2', patch)]);

      expect(result).toEqual({ status: 'rejected', code });
      // Whole-batch refusal: not one row of the batch may reach the index.
      expect(record$.batches).toHaveLength(0);
      expect(record$.beginPasses).toBe(0);
    });

    it('rejects an oversized batch before touching the writer', async () => {
      const { handle, record: record$ } = setup();
      const oversized = Array.from({ length: 201 }, (_, i) => record(`e-${i}`));

      const result = await handle.project(oversized);

      expect(result).toEqual({ status: 'rejected', code: 'PROJECTION_BATCH_INVALID' });
      expect(record$.batches).toHaveLength(0);
    });

    it('handles an empty batch as a no-op that is still "indexed"', async () => {
      const { handle } = setup();
      expect(await handle.project([])).toEqual({
        status: 'indexed',
        indexed: 0,
        embedded: 0,
        skipped: [],
      });
    });
  });

  describe('removal', () => {
    it('deletes only its OWN namespace, deduplicated, and reports the count', async () => {
      const { writer, record } = stubWriter();
      const service = new SearchSourceService(writer, stubEntitlement().port);
      const handle = service.register({
        descriptor: descriptor(),
        authorize: async () => ({ entries: [] }),
      });

      const result = await handle.remove(['a', 'a', 'b']);

      expect(result).toEqual({ status: 'removed', removed: 2 });
      expect(record.removals).toEqual([
        { sourceType: 'EXTERNAL', sourceKey: 'test.source', sourceIds: ['a', 'b'] },
      ]);
    });

    it('rejects invalid ids without calling the writer', async () => {
      const { writer, record } = stubWriter();
      const service = new SearchSourceService(writer, stubEntitlement().port);
      const handle = service.register({
        descriptor: descriptor(),
        authorize: async () => ({ entries: [] }),
      });

      expect(await handle.remove(['ok', 'bad id'])).toEqual({
        status: 'rejected',
        code: 'REMOVAL_IDS_INVALID',
      });
      expect(record.removals).toHaveLength(0);
    });
  });

  describe('authorization dispatch', () => {
    const setup = () => {
      const { writer } = stubWriter();
      return new SearchSourceService(writer, stubEntitlement().port);
    };

    it('issues ONE batched call per source with the TRUSTED actor, deduplicating ids', async () => {
      const service = setup();
      const callsA: unknown[] = [];
      const callsB: unknown[] = [];

      service.register({
        descriptor: descriptor({ key: 'test.a' }),
        authorize: async (request) => {
          callsA.push(request);
          return { entries: [] };
        },
      });
      service.register({
        descriptor: descriptor({ key: 'test.b' }),
        authorize: async (request) => {
          callsB.push(request);
          return { entries: [] };
        },
      });

      await service.authorize(
        { userId: 'user-1', tenantId: 'tenant-a', permissions: ['test.read'] },
        [
          { sourceKey: 'test.a', entityId: 'x' },
          { sourceKey: 'test.a', entityId: 'x' }, // found by both arms: one id, one question
          { sourceKey: 'test.a', entityId: 'y' },
          { sourceKey: 'test.b', entityId: 'z' },
        ]
      );

      // The actor travels VERBATIM — identity, including its authority set, is what a
      // source receives; the platform neither trims it nor interprets it.
      expect(callsA).toEqual([
        {
          actor: { userId: 'user-1', tenantId: 'tenant-a', permissions: ['test.read'] },
          entityIds: ['x', 'y'],
        },
      ]);
      expect(callsB).toEqual([
        {
          actor: { userId: 'user-1', tenantId: 'tenant-a', permissions: ['test.read'] },
          entityIds: ['z'],
        },
      ]);
    });

    it('returns only entries the source authorized, keyed by the external candidate key', async () => {
      const service = setup();
      const at = new Date('2026-03-03T00:00:00.000Z');

      service.register({
        descriptor: descriptor({ key: 'test.a', routeTemplate: '/home/test/:id' }),
        authorize: async (request) => ({
          entries: request.entityIds
            .filter((id) => id === 'allowed')
            .map((id) => ({
              entityId: id,
              title: `عنوان ${id}`,
              snippetFields: [`متن ${id}`],
              timestamp: at,
            })),
        }),
      });

      const authorized = await service.authorize(
        { userId: 'user-1', tenantId: 'tenant-a', permissions: [] },
        [
          { sourceKey: 'test.a', entityId: 'allowed' },
          { sourceKey: 'test.a', entityId: 'denied' },
        ]
      );

      expect([...authorized.keys()]).toEqual([externalCandidateKey('test.a', 'allowed')]);
      const entry = authorized.get(externalCandidateKey('test.a', 'allowed'))!;
      expect(entry.title).toBe('عنوان allowed');
      expect(entry.snippetFields).toEqual(['متن allowed']);
      expect(entry.timestamp).toBe(at);
      // The href is composed by the PLATFORM from the registered template — never
      // returned by the source.
      expect(entry.navigation).toEqual({ href: '/home/test/allowed' });
      expect(authorized.has(externalCandidateKey('test.a', 'denied'))).toBe(false);
    });

    it('URL-ENCODES the entity id into the composed route', async () => {
      const service = setup();
      service.register({
        descriptor: descriptor({ routeTemplate: '/home/test/:id' }),
        authorize: async (request) => ({
          entries: request.entityIds.map((id) => ({
            entityId: id,
            title: 't',
            snippetFields: ['s'],
            timestamp: new Date(0),
          })),
        }),
      });

      const authorized = await service.authorize(
        { userId: 'user-1', tenantId: null, permissions: [] },
        [{ sourceKey: 'test.source', entityId: 'a/b' }]
      );

      expect(authorized.get(externalCandidateKey('test.source', 'a/b'))!.navigation).toEqual({
        href: '/home/test/a%2Fb',
      });
    });

    it('drops an UNREGISTERED source entirely (fail-closed), without calling anyone', async () => {
      const service = setup();

      const authorized = await service.authorize(
        { userId: 'user-1', tenantId: 'tenant-a', permissions: [] },
        [{ sourceKey: 'test.ghost', entityId: 'x' }]
      );

      expect(authorized.size).toBe(0);
    });

    it('drops a source whose adapter THROWS, leaving other sources intact', async () => {
      const service = setup();
      service.register({
        descriptor: descriptor({ key: 'test.broken' }),
        authorize: async () => {
          throw new Error('source database is down');
        },
      });
      service.register({
        descriptor: descriptor({ key: 'test.ok', routeTemplate: '/home/ok/:id' }),
        authorize: async (request) => ({
          entries: request.entityIds.map((id) => ({
            entityId: id,
            title: 'ok',
            snippetFields: ['ok'],
            timestamp: new Date(0),
          })),
        }),
      });

      const authorized = await service.authorize(
        { userId: 'user-1', tenantId: 'tenant-a', permissions: [] },
        [
          { sourceKey: 'test.broken', entityId: 'b1' },
          { sourceKey: 'test.ok', entityId: 'o1' },
        ]
      );

      // The failing source contributes NOTHING; the healthy one is untouched.
      expect([...authorized.keys()]).toEqual([externalCandidateKey('test.ok', 'o1')]);
    });

    it('drops a source whose answer fails validation — no partial trust', async () => {
      const service = setup();
      service.register({
        descriptor: descriptor(),
        // An id the platform never asked about: an injection attempt, refused wholesale.
        authorize: async () => ({
          entries: [
            { entityId: 'invented', title: 'x', snippetFields: ['x'], timestamp: new Date(0) },
          ],
        }),
      });

      const authorized = await service.authorize(
        { userId: 'user-1', tenantId: 'tenant-a', permissions: [] },
        [{ sourceKey: 'test.source', entityId: 'asked' }]
      );

      expect(authorized.size).toBe(0);
    });
  });

  /**
   * PHASE SEARCH-ENTITLEMENT: the SOURCE-AVAILABILITY GATE.
   *
   * The gate exists because a source's rows can only be reachable while the tenancy is
   * entitled to the capability they belong to. What is pinned here is the PLATFORM's half:
   * that the DECLARED metadata drives the decision, that the port is asked at most once per
   * applicable source and never for a source that declared nothing, and that every way of
   * failing to obtain an answer means NOT available — the same fail-closed reading the
   * authorization dispatcher above applies to a malformed answer.
   */
  describe('source availability', () => {
    /** A port whose answer per test is fixed: `ok`, a refusal, or a throw. */
    const gatedPort = (
      decision: { ok: true } | { ok: false; failure: string } | Error
    ): { port: EntitlementPort; asked: jest.Mock } => {
      const asked = jest.fn(async () => {
        if (decision instanceof Error) throw decision;
        return decision;
      });

      return { port: { decide: asked } as unknown as EntitlementPort, asked };
    };

    it('makes a source with NO requirement available WITHOUT asking the port', async () => {
      const { writer } = stubWriter();
      const { port, asked } = gatedPort({ ok: false, failure: 'MODULE_DISABLED' });
      const service = new SearchSourceService(writer, port);

      service.register({ descriptor: descriptor(), authorize: async () => ({ entries: [] }) });

      expect([...(await service.availableSourceKeys())]).toEqual(['test.source']);
      expect(asked).not.toHaveBeenCalled();
    });

    it('asks the MODULE question — and only it — for a module-only requirement', async () => {
      const { writer } = stubWriter();
      const { port, asked } = gatedPort({ ok: true });
      const service = new SearchSourceService(writer, port);

      service.register({
        descriptor: descriptor({ requiredModuleId: 'hr' }),
        authorize: async () => ({ entries: [] }),
      });

      expect(await service.availableSourceKeys()).toEqual(new Set(['test.source']));
      expect(asked).toHaveBeenCalledTimes(1);
      expect(asked).toHaveBeenCalledWith({ moduleId: 'hr' });
    });

    it('asks the FEATURE question, with its module, for a feature requirement', async () => {
      const { writer } = stubWriter();
      const { port, asked } = gatedPort({ ok: true });
      const service = new SearchSourceService(writer, port);

      service.register({
        descriptor: descriptor({ requiredModuleId: 'hr', requiredFeatureId: 'leave' }),
        authorize: async () => ({ entries: [] }),
      });

      expect(await service.availableSourceKeys()).toEqual(new Set(['test.source']));
      expect(asked).toHaveBeenCalledWith({ moduleId: 'hr', featureId: 'leave' });
    });

    it.each([
      ['FEATURE_NOT_GRANTED', { ok: false, failure: 'FEATURE_NOT_GRANTED' }],
      ['FEATURE_DISABLED', { ok: false, failure: 'FEATURE_DISABLED' }],
      ['FEATURE_NOT_FOUND', { ok: false, failure: 'FEATURE_NOT_FOUND' }],
      ['MODULE_DISABLED', { ok: false, failure: 'MODULE_DISABLED' }],
      ['MODULE_NOT_FOUND', { ok: false, failure: 'MODULE_NOT_FOUND' }],
      ['MODULE_FORBIDDEN', { ok: false, failure: 'MODULE_FORBIDDEN' }],
    ] as const)('excludes the source on a %s refusal', async (_code, decision) => {
      const { writer } = stubWriter();
      const { port } = gatedPort(decision);
      const service = new SearchSourceService(writer, port);

      service.register({
        descriptor: descriptor({ requiredModuleId: 'hr', requiredFeatureId: 'leave' }),
        authorize: async () => ({ entries: [] }),
      });

      expect((await service.availableSourceKeys()).has('test.source')).toBe(false);
    });
    it('FAILS CLOSED when the registry throws — no source, and nothing propagates', async () => {
      const { writer } = stubWriter();
      const { port } = gatedPort(new Error('core_db is down'));
      const service = new SearchSourceService(writer, port);

      service.register({
        descriptor: descriptor({ requiredModuleId: 'hr', requiredFeatureId: 'leave' }),
        authorize: async () => ({ entries: [] }),
      });

      expect((await service.availableSourceKeys()).has('test.source')).toBe(false);
    });

    it('asks ONCE per declared requirement, and NONE for a source that declared nothing', async () => {
      const { writer } = stubWriter();
      const { port, asked } = gatedPort({ ok: true });
      const service = new SearchSourceService(writer, port);

      service.register({
        descriptor: descriptor({
          key: 'test.gated',
          requiredModuleId: 'hr',
          requiredFeatureId: 'leave',
        }),
        authorize: async () => ({ entries: [] }),
      });
      service.register({
        descriptor: descriptor({
          key: 'test.gated-two',
          requiredModuleId: 'hr',
          requiredFeatureId: 'leave',
        }),
        authorize: async () => ({ entries: [] }),
      });
      service.register({
        descriptor: descriptor({ key: 'test.open' }),
        authorize: async () => ({ entries: [] }),
      });

      const available = await service.availableSourceKeys();

      // Two sources declared a requirement, two questions; the third declared none and cost
      // nothing — the bound the query path's "resolve once per search" relies on.
      expect(asked).toHaveBeenCalledTimes(2);
      expect([...available].sort()).toEqual(['test.gated', 'test.gated-two', 'test.open']);
    });

    it('refuses, at REGISTRATION, a descriptor whose requirement the validator rejects', () => {
      const { writer } = stubWriter();
      const service = new SearchSourceService(writer, stubEntitlement().port);

      // A feature with no module would leave the gate with no module level to ask about, so it
      // must fail at composition rather than leave the source permanently unreachable.
      expect(() =>
        service.register({
          descriptor: descriptor({ requiredFeatureId: 'leave' }),
          authorize: async () => ({ entries: [] }),
        })
      ).toThrow(SearchSourceRegistrationError);

      expect(service.list()).toEqual([]);
    });

    it('reports the source available the moment the decision allows it — no cache outlives a grant', async () => {
      const { writer } = stubWriter();
      let allowed = false;
      const port = {
        decide: async () =>
          allowed ? { ok: true } : { ok: false, failure: 'FEATURE_NOT_GRANTED' },
      } as unknown as EntitlementPort;
      const service = new SearchSourceService(writer, port);

      service.register({
        descriptor: descriptor({ requiredModuleId: 'hr', requiredFeatureId: 'leave' }),
        authorize: async () => ({ entries: [] }),
      });

      expect((await service.availableSourceKeys()).has('test.source')).toBe(false);

      allowed = true;

      // An admin console that says "granted" while the product still says "not found" is
      // exactly the failure a cached decision here would cause, so the answer is read fresh.
      expect((await service.availableSourceKeys()).has('test.source')).toBe(true);
    });
  });

  /**
   * PHASE HR-SEARCH-5: THE QUERY-RELEVANCE ADVISOR, at the seam that runs it.
   *
   * What is asserted here is the PLATFORM's side of the contract: who is asked, what is handed over, which
   * answers mean "refused", and that a misbehaving source can only ever refuse ITSELF. The policy behind an
   * individual answer belongs to the source that owns it and is tested there.
   */
  describe('query relevance', () => {
    it('suppresses ONLY the source that refused, and leaves every other source alone', () => {
      const { writer } = stubWriter();
      const service = new SearchSourceService(writer, stubEntitlement().port);

      service.register({
        descriptor: descriptor({ key: 'a.source' }),
        authorize: async () => ({ entries: [] }),
        relevance: () => SEARCH_SOURCE_RELEVANCE.SUPPRESS,
      });
      service.register({
        descriptor: descriptor({ key: 'b.source' }),
        authorize: async () => ({ entries: [] }),
        relevance: () => SEARCH_SOURCE_RELEVANCE.ALLOW,
      });
      // No advisor at all: the source keeps the behaviour it had before the capability existed.
      service.register({
        descriptor: descriptor({ key: 'c.source' }),
        authorize: async () => ({ entries: [] }),
      });

      const suppressed = service.suppressIrrelevant('هر چه');

      expect([...suppressed]).toEqual(['a.source']);
    });

    it('reads UNCERTAIN, an unrecognised answer and a THROW as a refusal — fail-closed for that source', () => {
      const { writer } = stubWriter();
      const service = new SearchSourceService(writer, stubEntitlement().port);

      for (const [key, answer] of [
        ['uncertain.source', () => SEARCH_SOURCE_RELEVANCE.UNCERTAIN],
        ['unknown.source', () => 'allow'],
        ['undefined.source', () => undefined],
        [
          'throwing.source',
          () => {
            throw new Error('advisor bug');
          },
        ],
      ] as const) {
        service.register({
          descriptor: descriptor({ key }),
          authorize: async () => ({ entries: [] }),
          relevance: answer as never,
        });
      }

      // `UNCERTAIN` is NOT permission, and an answer nobody can read is not permission either: a source
      // that chose to answer has vouched, and a source that broke has not.
      expect([...service.suppressIrrelevant('هر چه')].sort()).toEqual([
        'throwing.source',
        'uncertain.source',
        'undefined.source',
        'unknown.source',
      ]);
    });

    it('hands the advisor the NORMALIZED query and nothing else, once per source', () => {
      const { writer } = stubWriter();
      const service = new SearchSourceService(writer, stubEntitlement().port);
      const relevance = jest.fn(() => SEARCH_SOURCE_RELEVANCE.ALLOW);

      service.register({
        descriptor: descriptor(),
        authorize: async () => ({ entries: [] }),
        relevance,
      });

      service.suppressIrrelevant('حقوق کارکنان');

      // No actor, no tenant, no candidate: the answer cannot vary per user and cannot become an access
      // decision, which is what the signature has to guarantee.
      expect(relevance).toHaveBeenCalledTimes(1);
      expect(relevance).toHaveBeenCalledWith({ normalizedQuery: 'حقوق کارکنان' });
    });
  });

  /**
   * PHASE HR-SEARCH-5: THE IDENTITY DISPATCH, at the seam that runs it.
   *
   * The contract's rule is asserted where it is enforced: an identity is asked for ONLY an id the source
   * itself authorized, is keyed by the same external candidate key the authorization map uses, and is
   * FAIL-CLOSED — every refusal, throw or malformed answer leaves results VISIBLE and ungrouped, because
   * the failure mode of a composition fact must cost a duplicate card and never hide a row.
   */
  describe('identity dispatch', () => {
    const actor = { userId: 'u1', tenantId: 'tenant-a', permissions: [] };
    const identityFor = (subjectId: string) =>
      deriveSearchResultIdentity(SEARCH_RESULT_IDENTITY_PERSON_ACCOUNT, 'tenant-a', subjectId);

    it('asks once per source, about the ids it was given, and keys the answer like authorization does', async () => {
      const { writer } = stubWriter();
      const service = new SearchSourceService(writer, stubEntitlement().port);
      const identities = jest.fn(async (request: { entityIds: readonly string[] }) => ({
        assignments: request.entityIds.map((entityId) => ({
          entityId,
          identity: identityFor(`acct-${entityId}`),
        })),
      }));

      service.register({
        descriptor: descriptor({ key: 'a.source' }),
        authorize: async () => ({ entries: [] }),
        deduplicationIdentities: identities,
      });

      const found = await service.identify(actor, [
        { sourceKey: 'a.source', entityId: 'one' },
        { sourceKey: 'a.source', entityId: 'one' },
        { sourceKey: 'a.source', entityId: 'two' },
      ]);

      // ONE call for the batch, with the duplicate removed — never one call per candidate.
      expect(identities).toHaveBeenCalledTimes(1);
      expect(identities).toHaveBeenCalledWith({ actor, entityIds: ['one', 'two'] });
      expect([...found.keys()].sort()).toEqual([
        externalCandidateKey('a.source', 'one'),
        externalCandidateKey('a.source', 'two'),
      ]);
      expect(found.get(externalCandidateKey('a.source', 'one'))).toEqual(identityFor('acct-one'));
      expect(actor.tenantId).toBe('tenant-a');
    });

    it('asks NOTHING of a source with no identity capability, and nothing at all for an empty batch', async () => {
      const { writer } = stubWriter();
      const service = new SearchSourceService(writer, stubEntitlement().port);

      service.register({
        descriptor: descriptor({ key: 'a.source' }),
        authorize: async () => ({ entries: [] }),
      });

      expect(
        (await service.identify(actor, [{ sourceKey: 'a.source', entityId: 'one' }])).size
      ).toBe(0);
      expect((await service.identify(actor, [])).size).toBe(0);
      // An UNREGISTERED key is dropped rather than guessed at — the same fail-closed reading
      // authorization applies to a source this runtime does not serve.
      expect(
        (await service.identify(actor, [{ sourceKey: 'ghost.source', entityId: 'x' }])).size
      ).toBe(0);
    });

    it('discards an answer that names an id the source never authorized — no partial trust', async () => {
      const { writer } = stubWriter();
      const service = new SearchSourceService(writer, stubEntitlement().port);

      service.register({
        descriptor: descriptor({ key: 'a.source' }),
        authorize: async () => ({ entries: [] }),
        deduplicationIdentities: async () => ({
          // `somebody-else` was never asked about, so the whole answer is refused: an identity for an
          // unauthorized row would be a grouping claim about a row the actor may not read.
          assignments: [{ entityId: 'somebody-else', identity: identityFor('acct-x') }],
        }),
      });

      expect(
        (await service.identify(actor, [{ sourceKey: 'a.source', entityId: 'one' }])).size
      ).toBe(0);
    });

    it('discards a THROWING answer, leaving every result visible and ungrouped', async () => {
      const { writer } = stubWriter();
      const service = new SearchSourceService(writer, stubEntitlement().port);

      service.register({
        descriptor: descriptor({ key: 'a.source' }),
        authorize: async () => ({ entries: [] }),
        deduplicationIdentities: async () => {
          throw new Error('identity read failed');
        },
      });

      expect(
        (await service.identify(actor, [{ sourceKey: 'a.source', entityId: 'one' }])).size
      ).toBe(0);
    });
  });
});
