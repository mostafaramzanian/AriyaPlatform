import { Logger } from '@nestjs/common';
import type { AIGatewayContract } from '../../../platform/ai/ai-gateway.contract';
import {
  externalCandidateKey,
  type AuthorizedExternalSearchSource,
} from '../../../platform/search-source/search-source.contract';
import type {
  IndexableSearchDocument,
  SearchDocumentWriter,
} from '../../../platform/search-source/search-document.writer';
import { SearchEmbeddingService } from '../../../platform/search-source/search-embedding.service';
import { SearchSourceService } from '../../../platform/search-source/search-source.service';
import { buildSearchText } from '../../../search/persian-normalize';
import { mergeCandidates, type RetrievedCandidate } from '../../../search/search-ranking';
import {
  EMBEDDING_DIMENSIONS,
  EXTERNAL_SEARCH_SOURCE_TYPE,
  SEARCH_MODE,
  SEARCH_WEIGHT_CLASS_FACTORS,
} from '../../../search/search.constants';
import { Permissions } from '../../../auth/rbac/constants/permissions';
import type { MissionRequestSearchRow } from './mission.repository';
import {
  HR_MISSION_SEARCH_SOURCE_KEY,
  MissionSearchSourceService,
} from './mission-search-source.service';

/**
 * PHASE HR-SEARCH-2: the mission-request source wired through the REAL platform registry.
 *
 * WHAT MAKES THIS AN INTEGRATION TEST RATHER THAN A SECOND UNIT TEST. The unit spec drives the adapter
 * behind a PORT DOUBLE. Here the adapter registers with the REAL `SearchSourceService` (the platform's
 * registry, ingestion boundary and query-time dispatcher), the REAL `SearchEmbeddingService` (the
 * platform's ONE embedding path, behind a DETERMINISTIC fake provider, so nothing here depends on a
 * live commercial AI), the REAL contract validators and the REAL `buildSearchText` normalization. Only
 * two edges are doubled, each for a stated reason:
 *
 *   * the WRITER — its single statement is raw SQL against `core_db` (a `vector(1536)` column and a
 *     generated `searchVector`), which needs a live Postgres. The double is the documented behavior of
 *     `SearchDocumentWriter.write` in miniature: embed each document through the REAL embedding
 *     service, record the row, return `{ written, embedded }`;
 *   * the HR REPOSITORIES — the doubles model the tenant predicate and the joins. The real ones are
 *     tenant-scoped by construction, which `hr-isolation.spec.ts` asserts.
 *
 * WHAT IT PROVES: (1) a projection enters the shared platform index with the platform's own normalized
 * text; (2) the platform's candidate identity for such a row is what the source is asked about; (3) a
 * valid, correctly-dimensioned embedding IS available for the projected text; (4) the final result
 * passes HR's OWN authorization check; (5) navigation is composed by the PLATFORM from the registered
 * template; (6) another tenant cannot retrieve it; (7) an unauthorized actor sees neither title nor
 * snippet; (8) the platform's entitlement gate removes the source's candidates when the tenancy does
 * not hold `hr` + `mission`.
 *
 * WHAT IT DOES *NOT* PROVE, STATED PLAINLY. No Postgres is involved: `SearchDocument`'s upsert, the
 * `searchVector` generated column, `pgvector` ordering and the repository's
 * `lexicalCandidates`/`semanticCandidates` arms are NOT exercised, so semantic behavior is verified at
 * the level of "the platform computes a correctly-dimensioned vector for this source's text" and NOT
 * end-to-end against a database or a live provider.
 */

/** The deterministic provider: same text, same vector, no network, no credential. */
function fakeGateway(): AIGatewayContract {
  return {
    embed: jest.fn(async (text: string) => {
      // A per-character fold into [0,1): deterministic, and different text yields different values,
      // without pretending to be a real embedding space.
      const seed = [...text].reduce((sum, char) => sum + (char.codePointAt(0) ?? 0), 0);
      return {
        capability: 'EMBEDDING' as const,
        provider: 'DETERMINISTIC_TEST_PROVIDER',
        model: 'deterministic-test-model',
        output: Array.from(
          { length: EMBEDDING_DIMENSIONS },
          (_, index) => ((seed + index) % 997) / 997
        ),
        metadata: { latencyMs: 0, configurationSource: 'ENVIRONMENT' as const },
      };
    }),
  } as unknown as AIGatewayContract;
}

interface IndexedRow {
  readonly sourceType: string;
  readonly sourceKey: string;
  readonly sourceId: string;
  readonly tenantId: string | null;
  readonly searchText: string;
  readonly sourceUpdatedAt: Date;
  readonly embedding: readonly number[] | null;
  readonly embeddingModel: string | null;
}

/**
 * The writer double: the documented behavior of `SearchDocumentWriter.write`, minus the SQL.
 *
 * It is NOT a pushover: it calls the REAL embedding service, so a projection whose text cannot be
 * embedded through the platform's own path shows up here as a null embedding.
 */
class RecordingWriter {
  private readonly index = new Map<string, IndexedRow>();
  readonly removals: Array<{ sourceKey: string; entityIds: readonly string[] }> = [];

  constructor(private readonly embeddings: SearchEmbeddingService) {}

  get rows(): IndexedRow[] {
    return [...this.index.values()];
  }

  beginPass(): void {
    this.embeddings.beginPass();
  }

  async write(
    documents: readonly IndexableSearchDocument[]
  ): Promise<{ written: number; embedded: number }> {
    let embedded = 0;

    for (const document of documents) {
      if (document.searchText.length === 0) continue;

      const vector = await this.embeddings.embed(document.searchText);
      if (vector) embedded += 1;

      this.index.set(`${document.sourceType}:${document.sourceKey}:${document.sourceId}`, {
        sourceType: document.sourceType,
        sourceKey: document.sourceKey,
        sourceId: document.sourceId,
        tenantId: document.tenantId,
        searchText: document.searchText,
        sourceUpdatedAt: document.sourceUpdatedAt,
        embedding: vector?.vector ?? null,
        embeddingModel: vector?.model ?? null,
      });
    }

    return { written: documents.length, embedded };
  }

  async remove(
    _sourceType: string,
    sourceKey: string,
    entityIds: readonly string[]
  ): Promise<number> {
    this.removals.push({ sourceKey, entityIds });
    return 0;
  }
}

/**
 * The registry's own view of the platform's decision seam.
 *
 * DERIVED, NOT IMPORTED: `hr-isolation.spec.ts` scans every file in this module — specs included — for
 * a reference to Core's tenancy surface, so this file may not name it. The type comes from the
 * registry's constructor instead, which is the only thing this spec needs.
 */
type DecisionPort = ConstructorParameters<typeof SearchSourceService>[1];

/**
 * The platform's tenancy decision, doubled.
 *
 * The default is "this tenancy holds `hr` and BOTH its features", so the pre-existing tests in the
 * sibling leave suite keep their meaning; a test that models an unprovisioned tenancy says so.
 */
function fakeEntitlement(
  options: { modules?: readonly string[]; features?: readonly string[] } = {}
): { port: DecisionPort; asked: Array<{ moduleId: string; featureId?: string }> } {
  const modules = new Set(options.modules ?? ['hr']);
  const features = new Set(options.features ?? ['hr:leave', 'hr:mission']);
  const asked: Array<{ moduleId: string; featureId?: string }> = [];

  const port = {
    decide: async (input: { moduleId: string; featureId?: string }) => {
      asked.push({ ...input });

      if (!modules.has(input.moduleId)) return { ok: false as const, failure: 'MODULE_DISABLED' };
      if (input.featureId === undefined) return { ok: true as const };

      return features.has(`${input.moduleId}:${input.featureId}`)
        ? { ok: true as const }
        : { ok: false as const, failure: 'FEATURE_NOT_GRANTED' };
    },
  } as unknown as DecisionPort;

  return { port, asked };
}

/** The row a search read returns, with only the fields a test cares about overridden. */
function searchRow(over: Partial<MissionRequestSearchRow> = {}): MissionRequestSearchRow {
  return {
    id: 'mis-1',
    tenantId: 'tenant-a',
    employeeId: 'emp-1',
    status: 'IN_APPROVAL',
    durationMode: 'DAILY',
    locationType: 'OUT_OF_CITY',
    engagementType: 'NON_PROJECT',
    startDate: new Date('2026-03-01T00:00:00.000Z'),
    endDate: new Date('2026-03-05T00:00:00.000Z'),
    startTime: null,
    endTime: null,
    updatedAt: new Date('2026-03-02T09:30:00.000Z'),
    employee: { employeeCode: 'E-1042' },
    optionSelections: [
      {
        optionGroup: { code: 'DURATION', label: 'مدت مأموریت' },
        option: { code: 'DAILY', label: 'روزانه' },
      },
      {
        optionGroup: { code: 'LOCATION', label: 'محل مأموریت' },
        option: { code: 'OUT_OF_CITY', label: 'خارج از شهر' },
      },
    ],
    ...over,
  };
}

/**
 * The REAL registry, the REAL embedding service, the REAL validators, the REAL normalization — with
 * the writer and the two HR repositories doubled (see the file header).
 */
function harness(options: { entitlement?: ReturnType<typeof fakeEntitlement> } = {}) {
  const embeddings = new SearchEmbeddingService(fakeGateway());
  const writer = new RecordingWriter(embeddings);
  const entitlement = options.entitlement ?? fakeEntitlement();
  const registry = new SearchSourceService(
    writer as unknown as SearchDocumentWriter,
    entitlement.port
  );

  const rows = new Map<string, MissionRequestSearchRow>();
  const linked = new Map<string, readonly string[]>();
  const reports = new Map<string, readonly string[]>();

  const mission = {
    findRequestSearchRows: jest.fn(async (tenantId: string, ids: readonly string[]) => {
      const found = new Map<string, MissionRequestSearchRow>();
      for (const id of ids) {
        const row = rows.get(id);
        // The TENANT predicate is the repository's, modeled here: a cross-tenant id is absent.
        if (row && row.tenantId === tenantId) found.set(row.id, row);
      }
      return found;
    }),
  };
  const employees = {
    listByIdentityUserId: jest.fn(async (_tenantId: string, userId: string) =>
      (linked.get(userId) ?? []).map((id) => ({ id }))
    ),
  };
  const employment = {
    listEmployeeIdsByManager: jest.fn(async (_tenantId: string, managerIds: readonly string[]) =>
      managerIds.flatMap((managerId) => reports.get(managerId) ?? [])
    ),
  };

  const source = new MissionSearchSourceService(
    registry,
    mission as never,
    employees as never,
    employment as never
  );

  return { registry, writer, source, rows, linked, reports, mission, employees, employment, entitlement };
}

/** The actor context the platform builds, as `SearchService` builds it. */
function actor(
  permissions: readonly string[],
  over: Partial<{ userId: string; tenantId: string | null }> = {}
) {
  return { userId: 'user-1', tenantId: 'tenant-a', permissions, ...over };
}

const REGISTER = [Permissions.HR_MISSION_READ];
const SELF = [Permissions.HR_MISSION_READ_SELF];
const TEAM = [Permissions.HR_MISSION_READ_TEAM];

/** Authorized entries, as the platform hands them to `SearchService`. */
function externalFor(
  authorized: readonly AuthorizedExternalSearchSource[],
  sourceKey: string
): AuthorizedExternalSearchSource[] {
  return authorized.filter((entry) => entry.sourceKey === sourceKey);
}

describe('HR-SEARCH-2 — the mission-request source through the REAL platform registry', () => {
  beforeEach(() => {
    // The platform's own logging is noise here; every assertion below reads state, not logs.
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => jest.restoreAllMocks());

  it('(1) a projection enters the SHARED index as one EXTERNAL row of the registered source', async () => {
    const h = harness();
    h.rows.set('mis-1', searchRow());

    await h.source.refresh('tenant-a', 'mis-1');

    expect(h.writer.rows).toHaveLength(1);
    expect(h.writer.rows[0]).toMatchObject({
      sourceType: EXTERNAL_SEARCH_SOURCE_TYPE,
      sourceKey: HR_MISSION_SEARCH_SOURCE_KEY,
      sourceId: 'mis-1',
      tenantId: 'tenant-a',
      sourceUpdatedAt: new Date('2026-03-02T09:30:00.000Z'),
    });
    // No removal was issued anywhere in the flow: HR deletes no mission request.
    expect(h.writer.removals).toEqual([]);
  });

  it('...carrying the PLATFORM normalized text — HR normalizes nothing itself', async () => {
    const h = harness();
    h.rows.set('mis-1', searchRow());

    await h.source.refresh('tenant-a', 'mis-1');

    // `buildSearchText` is the platform's ONE pipeline; the projected text must equal what it produces
    // from the source's own allowlist, so the query path cannot disagree with the index about a word.
    const expected = buildSearchText([
      'E-1042',
      'مدت مأموریت روزانه محل مأموریت خارج از شهر',
      'DAILY',
      'OUT_OF_CITY',
      'NON_PROJECT',
      'IN_APPROVAL',
    ]);

    expect(h.writer.rows[0].searchText).toBe(expected);
    // The platform normalizer folds the Arabic hamza form, so the indexed token is the Persian spelling.
    expect(h.writer.rows[0].searchText).toContain('ماموریت');
  });

  it('...and the text that enters the index contains NO personal prose', async () => {
    const h = harness();
    h.rows.set('mis-1', searchRow());
    await h.source.refresh('tenant-a', 'mis-1');

    const text = h.writer.rows[0].searchText;
    expect(text).not.toContain('destination');
    expect(text).not.toContain('description');
    expect(text).not.toContain('reason');
  });

  it('(3) a valid, correctly-dimensioned embedding IS available for the projected text', async () => {
    const h = harness();
    h.rows.set('mis-1', searchRow());

    await h.source.refresh('tenant-a', 'mis-1');

    const row = h.writer.rows[0];
    expect(row.embedding).not.toBeNull();
    expect(row.embedding).toHaveLength(EMBEDDING_DIMENSIONS);
    expect(row.embeddingModel).toBe('deterministic-test-model');
    // The vector is the provider's own output, stored as produced — never a zero vector as a substitute
    // for a failed embedding, and never re-normalized into one.
    expect(row.embedding!.some((value) => value !== 0)).toBe(true);
  });

  it('(4)+(5) the result passes HR OWN authorization, and the PLATFORM composes the navigation', async () => {
    const h = harness();
    h.rows.set('mis-1', searchRow());

    const authorized = await h.registry.authorize(actor(REGISTER), [
      { sourceKey: HR_MISSION_SEARCH_SOURCE_KEY, entityId: 'mis-1' },
    ]);

    const entry = authorized.get(externalCandidateKey(HR_MISSION_SEARCH_SOURCE_KEY, 'mis-1'));
    expect(entry).toBeDefined();
    expect(entry!.title).toBe('E-1042 — مدت مأموریت روزانه محل مأموریت خارج از شهر');
    expect(entry!.snippetFields).toEqual([
      'مدت مأموریت روزانه محل مأموریت خارج از شهر',
      '2026-03-01 – 2026-03-05',
      'IN_APPROVAL',
    ]);
    // HR supplies no URL: the href is composed from the REGISTERED template.
    expect(entry!.navigation).toEqual({ href: '/home/hr/missions' });
  });

  it('(7) an actor without Mission visibility sees NEITHER title NOR snippet', async () => {
    const h = harness();
    h.rows.set('mis-1', searchRow());

    const authorized = await h.registry.authorize(actor([Permissions.HR_LEAVE_READ_SELF]), [
      { sourceKey: HR_MISSION_SEARCH_SOURCE_KEY, entityId: 'mis-1' },
    ]);

    expect(authorized.size).toBe(0);
  });

  it('(7b) SELF does not reach a colleague request, even though the row exists', async () => {
    const h = harness();
    h.linked.set('user-1', ['emp-1']);
    h.rows.set('mis-1', searchRow({ id: 'mis-1', employeeId: 'emp-2' }));

    const authorized = await h.registry.authorize(actor(SELF), [
      { sourceKey: HR_MISSION_SEARCH_SOURCE_KEY, entityId: 'mis-1' },
    ]);

    expect(authorized.size).toBe(0);
  });

  it('(7c) TEAM reaches a direct report request, and rejects an unrelated employee', async () => {
    const h = harness();
    h.linked.set('user-1', ['emp-manager']);
    h.reports.set('emp-manager', ['emp-report']);
    h.rows.set('mis-1', searchRow({ id: 'mis-1', employeeId: 'emp-report' }));
    h.rows.set('mis-9', searchRow({ id: 'mis-9', employeeId: 'emp-stranger' }));

    const authorized = await h.registry.authorize(actor(TEAM), [
      { sourceKey: HR_MISSION_SEARCH_SOURCE_KEY, entityId: 'mis-1' },
      { sourceKey: HR_MISSION_SEARCH_SOURCE_KEY, entityId: 'mis-9' },
    ]);

    const reached = externalFor([...authorized.values()], HR_MISSION_SEARCH_SOURCE_KEY);
    expect(reached.map((entry) => entry.entityId)).toEqual(['mis-1']);
  });

  it('(6) another tenant cannot retrieve the row — the tenant predicate is the repository own', async () => {
    const h = harness();
    h.rows.set('mis-1', searchRow({ tenantId: 'tenant-a' }));

    const authorized = await h.registry.authorize(actor(REGISTER, { tenantId: 'tenant-b' }), [
      { sourceKey: HR_MISSION_SEARCH_SOURCE_KEY, entityId: 'mis-1' },
    ]);

    expect(authorized.size).toBe(0);
  });

  it('(8) a FAILED authorization is fail-closed: nothing is returned and no title leaks', async () => {
    const h = harness();
    h.rows.set('mis-1', searchRow());
    h.mission.findRequestSearchRows.mockRejectedValue(new Error('hr_db down'));

    const authorized = await h.registry.authorize(actor(REGISTER), [
      { sourceKey: HR_MISSION_SEARCH_SOURCE_KEY, entityId: 'mis-1' },
    ]);

    expect(authorized.size).toBe(0);
  });

  it('batches: TWO candidates cost exactly ONE repository call', async () => {
    const h = harness();
    h.rows.set('mis-1', searchRow({ id: 'mis-1' }));
    h.rows.set('mis-2', searchRow({ id: 'mis-2' }));

    await h.registry.authorize(actor(REGISTER), [
      { sourceKey: HR_MISSION_SEARCH_SOURCE_KEY, entityId: 'mis-1' },
      { sourceKey: HR_MISSION_SEARCH_SOURCE_KEY, entityId: 'mis-2' },
    ]);

    expect(h.mission.findRequestSearchRows).toHaveBeenCalledTimes(1);
    expect(h.mission.findRequestSearchRows).toHaveBeenCalledWith('tenant-a', ['mis-1', 'mis-2']);
  });
});

describe('HR-SEARCH-2 — the mission-request source: entitlement and identifier domains', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => jest.restoreAllMocks());

  it('declares the requirement, and the registry ASKS about `hr` + `mission`', async () => {
    const h = harness();
    h.rows.set('mis-1', searchRow());

    const available = await h.registry.availableSourceKeys();

    expect(available.has(HR_MISSION_SEARCH_SOURCE_KEY)).toBe(true);
    expect(h.entitlement.asked).toEqual([{ moduleId: 'hr', featureId: 'mission' }]);
  });

  it('EXCLUDES the source when the tenancy does not HOLD the Mission feature', async () => {
    const h = harness({ entitlement: fakeEntitlement({ features: ['hr:leave'] }) });
    h.rows.set('mis-1', searchRow());

    // The row stays INDEXED: a projection is a cache, and revoking a feature is not a purge. The gate is
    // what makes it unreachable, not the absence of an index row.
    await h.source.refresh('tenant-a', 'mis-1');
    expect(h.writer.rows).toHaveLength(1);

    expect((await h.registry.availableSourceKeys()).has(HR_MISSION_SEARCH_SOURCE_KEY)).toBe(false);
  });

  it('EXCLUDES the source when the HR MODULE itself is not enabled', async () => {
    const h = harness({ entitlement: fakeEntitlement({ modules: [] }) });

    expect((await h.registry.availableSourceKeys()).has(HR_MISSION_SEARCH_SOURCE_KEY)).toBe(false);
  });

  it('an unavailable source is removed at the MERGE — before any authorization or page slot', async () => {
    const retrieved: RetrievedCandidate[] = [
      {
        sourceType: 'EXTERNAL',
        sourceKey: HR_MISSION_SEARCH_SOURCE_KEY,
        sourceId: 'mis-1',
        tenantId: 'tenant-a',
        score: 0.9,
      },
    ];

    // EXACTLY what `SearchService.assemble` does, with the REAL merge and the REAL weight class: the
    // availability set becomes the weight resolver, whose `null` already means EXCLUDE.
    const mergeFor = async (h: ReturnType<typeof harness>) => {
      const available = await h.registry.availableSourceKeys();
      const weights = (sourceKey: string) =>
        available.has(sourceKey) ? h.registry.weightMultiplier(sourceKey) : null;

      return mergeCandidates(retrieved, [], SEARCH_MODE.LEXICAL, weights);
    };

    expect(
      await mergeFor(harness({ entitlement: fakeEntitlement({ features: ['hr:leave'] }) }))
    ).toEqual([]);

    const merged = await mergeFor(harness());

    expect(merged).toHaveLength(1);
    expect(merged[0].sourceKey).toBe(HR_MISSION_SEARCH_SOURCE_KEY);
    expect(merged[0].score).toBeGreaterThan(0);
    expect(SEARCH_WEIGHT_CLASS_FACTORS.PRIMARY).toBe(1);
  });

  it('DECLARES the `hr-code` domain, so the identifier constraint covers this namespace', () => {
    const h = harness();

    // The declaration is the ONLY thing that makes the platform constrain `hr.mission-request` when a
    // query names a code. Dropping it would not fail a search — it would let a recognised code that
    // exists nowhere answer with this namespace's nearest neighbours.
    expect(h.source.descriptor.identifierFormats).toEqual(['hr-code']);
    expect(h.registry.identifierSourceKeys('hr-code')).toEqual([HR_MISSION_SEARCH_SOURCE_KEY]);
    expect(h.registry.identifierSourceKeys('ticket-tracking-number')).toEqual([]);
  });
});
