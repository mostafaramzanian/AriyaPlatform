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
import type { LeaveRequestSearchRow } from './leave.repository';
import { LeaveSearchSourceService } from './leave-search-source.service';

/**
 * PHASE HR-SEARCH-1: the leave-request source wired through the REAL platform registry.
 *
 * WHAT MAKES THIS AN INTEGRATION TEST RATHER THAN A SECOND UNIT TEST. The unit spec drives the
 * adapter behind a PORT DOUBLE. Here the adapter registers with the REAL `SearchSourceService`
 * (the platform's registry, ingestion boundary and query-time dispatcher), the REAL
 * `SearchEmbeddingService` (the platform's ONE embedding path, behind a DETERMINISTIC fake
 * provider, so nothing here depends on a live commercial AI), the REAL contract validators and
 * the REAL `buildSearchText` normalization. Only two edges are doubled, each for a stated reason:
 *
 *   * the WRITER — its single statement is raw SQL against `core_db` (a `vector(1536)` column and
 *     a generated `searchVector`), which needs a live Postgres. The double is the documented
 *     behavior of `SearchDocumentWriter.write` in miniature: embed each document through the REAL
 *     embedding service, record the row, return `{ written, embedded }`;
 *   * the HR REPOSITORIES — the double models the tenant predicate and the joins. The real ones
 *     are tenant-scoped by construction, which `hr-isolation.spec.ts` rule 7 asserts.
 *
 * WHAT IT PROVES, IN THE BRIEF'S OWN NUMBERING: (1) a projection enters the shared platform index
 * with the platform's own normalized text; (2) the platform's candidate identity for such a row is
 * what the source is asked about; (3) a valid, correctly-dimensioned embedding IS available for
 * the projected text; (4) the final result passes HR's OWN authorization check; (5) navigation is
 * composed by the PLATFORM from the registered template; (6) another tenant cannot retrieve it;
 * (7) an unauthorized actor sees neither title nor snippet.
 *
 * WHAT IT DOES *NOT* PROVE, STATED PLAINLY. No Postgres is involved: `SearchDocument`'s upsert,
 * the `searchVector` generated column, `pgvector` ordering and the repository's
 * `lexicalCandidates`/`semanticCandidates` arms are NOT exercised, so semantic behavior is
 * verified at the level of "the platform computes a correctly-dimensioned vector for this source's
 * text" and NOT end-to-end against a database or a live provider.
 */

/** The deterministic provider: same text, same vector, no network, no credential. */
function fakeGateway(): AIGatewayContract {
  return {
    embed: jest.fn(async (text: string) => {
      // A per-character fold into [0,1): deterministic, and different text yields different
      // values, without pretending to be a real embedding space.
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

/** One indexed projection row, as the writing pass leaves it. */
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

/** The writer edge: the documented behavior of `SearchDocumentWriter.write`, without SQL. */
class RecordingWriter {
  /**
   * ONE ROW PER (`sourceType`, `sourceKey`, `sourceId`) — the unique key the real upsert targets,
   * so a re-projection REPLACES rather than appends. That is what makes "the same row projected
   * twice is one row" assertable here instead of merely asserted in prose.
   */
  private readonly index = new Map<string, IndexedRow>();
  readonly removals: { sourceKey: string; entityIds: readonly string[] }[] = [];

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
 * DERIVED, NOT IMPORTED. `hr-isolation.spec.ts` scans every file in this module — specs
 * included — for a reference to Core's tenancy surface, so this file may not name it. The type
 * comes from the registry's constructor instead, which is the only thing this spec actually
 * needs (there is exactly one method, and `fakeEntitlement` implements it).
 */
type DecisionPort = ConstructorParameters<typeof SearchSourceService>[1];

/**
 * The platform's tenancy decision, doubled.
 *
 * PHASE SEARCH-ENTITLEMENT: `SearchSourceService` now takes a decision seam — the same one a
 * route's boundary guard consults — and asks it about every registered source that DECLARED a
 * requirement. The real implementation reads `core_db` (`ModuleRegistration` / `ModuleFeature` /
 * `ModuleFeatureGrant`), which this file deliberately does not touch; this double models exactly
 * the three facts that decision is made of (the module exists, the module is enabled, the feature
 * is held) so the assertions below are about the PLATFORM's use of a decision rather than about
 * the decision's own SQL.
 *
 * The default is "this tenancy holds `hr` and its `leave` feature", so every pre-existing test in
 * this file keeps its meaning; a test that models an unprovisioned tenancy says so explicitly.
 */
function fakeEntitlement(
  options: { modules?: readonly string[]; features?: readonly string[] } = {}
): { port: DecisionPort; asked: Array<{ moduleId: string; featureId?: string }> } {
  const modules = new Set(options.modules ?? ['hr']);
  const features = new Set(options.features ?? ['hr:leave']);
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

/** A row as `hr_db` returns it through `REQUEST_LABEL`, with only what a test overrides. */
function searchRow(over: Partial<LeaveRequestSearchRow> = {}): LeaveRequestSearchRow {
  return {
    id: 'req-1',
    tenantId: 'tenant-a',
    employeeId: 'emp-1',
    status: 'PENDING',
    startDate: new Date('2026-03-01T00:00:00.000Z'),
    endDate: new Date('2026-03-05T00:00:00.000Z'),
    startTime: null,
    endTime: null,
    updatedAt: new Date('2026-03-02T09:30:00.000Z'),
    employee: { employeeCode: 'E-1042' },
    leaveType: { code: 'ANNUAL', name: 'مرخصی استحقاقی' },
    ...over,
  };
}

/**
 * The composition, wired the way `HrModule` wires it: ONE registry (so a registration the platform
 * would refuse cannot be hidden), the real embedding service behind the deterministic provider,
 * and HR's adapter registering itself in its constructor.
 */
function harness(options: { entitlement?: ReturnType<typeof fakeEntitlement> } = {}) {
  const embeddings = new SearchEmbeddingService(fakeGateway());
  const writer = new RecordingWriter(embeddings);
  const entitlement = options.entitlement ?? fakeEntitlement();
  const registry = new SearchSourceService(
    writer as unknown as SearchDocumentWriter,
    entitlement.port
  );

  const rows = new Map<string, LeaveRequestSearchRow>();
  const linked = new Map<string, readonly string[]>();
  const reports = new Map<string, readonly string[]>();

  const leave = {
    findRequestSearchRows: jest.fn(async (tenantId: string, ids: readonly string[]) => {
      const found = new Map<string, LeaveRequestSearchRow>();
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

  const source = new LeaveSearchSourceService(
    registry,
    leave as never,
    employees as never,
    employment as never
  );

  return { registry, writer, source, rows, linked, reports, leave, employees, employment, entitlement };
}

/** The actor context the platform builds, as `SearchService` builds it. */
function actor(
  permissions: readonly string[],
  over: Partial<{ userId: string; tenantId: string | null }> = {}
) {
  return { userId: 'user-1', tenantId: 'tenant-a', permissions, ...over };
}

const REGISTER = [Permissions.HR_LEAVE_READ];
const SELF = [Permissions.HR_LEAVE_READ_SELF];
const TEAM = [Permissions.HR_LEAVE_READ_TEAM];


describe('HR-SEARCH-1 — the leave-request source through the REAL platform registry', () => {
  beforeEach(() => {
    // The platform's own logging is noise here; every assertion below reads state, not logs.
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => jest.restoreAllMocks());

  it('(1) a projection enters the SHARED index as one EXTERNAL row of the registered source', async () => {
    const h = harness();
    h.rows.set('req-1', searchRow());

    await h.source.refresh('tenant-a', 'req-1');

    expect(h.writer.rows).toHaveLength(1);
    expect(h.writer.rows[0]).toMatchObject({
      sourceType: EXTERNAL_SEARCH_SOURCE_TYPE,
      sourceKey: 'hr.leave-request',
      sourceId: 'req-1',
      tenantId: 'tenant-a',
      sourceUpdatedAt: new Date('2026-03-02T09:30:00.000Z'),
    });
    // No removal was issued anywhere in the flow: HR deletes no request.
    expect(h.writer.removals).toEqual([]);
  });

  it('...carrying the PLATFORM’s normalized text — HR normalizes nothing itself', async () => {
    const h = harness();
    h.rows.set('req-1', searchRow());

    await h.source.refresh('tenant-a', 'req-1');

    const { searchText } = h.writer.rows[0];
    expect(searchText).toBe(
      buildSearchText(['مرخصی استحقاقی', 'ANNUAL', 'E-1042', 'PENDING'])
    );
    // The platform's ONE pipeline did the work: `ANNUAL` is case-folded, the code's digits
    // survive, and the separator is gone.
    expect(searchText).toContain('annual');
    expect(searchText).toContain('1042');
    expect(searchText).not.toContain('-');
    expect(searchText).not.toContain('ANNUAL');
  });

  it('(3) a valid, correctly-dimensioned embedding IS available for the projected text', async () => {
    const h = harness();
    h.rows.set('req-1', searchRow());

    await h.source.refresh('tenant-a', 'req-1');

    // The REAL `SearchEmbeddingService` ran, behind the deterministic provider: this is the exact
    // function `SearchDocumentWriter.write` calls, and the width is the column's width.
    expect(h.writer.rows[0].embedding).toHaveLength(EMBEDDING_DIMENSIONS);
    expect(h.writer.rows[0].embeddingModel).toBe('deterministic-test-model');
    expect(h.writer.rows[0].embedding?.every((value) => value >= 0 && value < 1)).toBe(true);
  });

  it('is IDEMPOTENT: the same request projected twice is ONE index row', async () => {
    const h = harness();
    h.rows.set('req-1', searchRow());

    await h.source.refresh('tenant-a', 'req-1');
    await h.source.refresh('tenant-a', 'req-1');

    expect(h.writer.rows).toHaveLength(1);
  });

  it('a RE-STATED request updates the SAME row — the corrected type becomes searchable', async () => {
    const h = harness();
    h.rows.set('req-1', searchRow());
    await h.source.refresh('tenant-a', 'req-1');

    h.rows.set(
      'req-1',
      searchRow({
        leaveType: { code: 'SICK', name: 'مرخصی استعلاجی' },
        updatedAt: new Date('2026-03-03T10:00:00.000Z'),
      })
    );
    await h.source.refresh('tenant-a', 'req-1');

    expect(h.writer.rows).toHaveLength(1);
    expect(h.writer.rows[0].searchText).toContain('sick');
    expect(h.writer.rows[0].searchText).not.toContain('annual');
    expect(h.writer.rows[0].sourceUpdatedAt).toEqual(new Date('2026-03-03T10:00:00.000Z'));
  });
});

describe('HR-SEARCH-1 — the candidate→result path through the platform dispatcher', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => jest.restoreAllMocks());

  /** The identity the platform derives for an external candidate — the key the merge step uses. */
  const candidate = { sourceKey: 'hr.leave-request', entityId: 'req-1' };
  const key = externalCandidateKey('hr.leave-request', 'req-1');

  it('(2) resolves the registered weight CLASS for the ranking step', async () => {
    const h = harness();

    expect(h.registry.weightMultiplier('hr.leave-request')).toBe(
      SEARCH_WEIGHT_CLASS_FACTORS.PRIMARY
    );
    // A source this runtime never registered resolves to `null`, which the merge step reads as
    // "exclude the candidate" — an unknown owner has no authorization rule either.
    expect(h.registry.weightMultiplier('hr.mission')).toBeNull();
  });

  it('(4)+(5) authorizes the candidate and composes the href from the REGISTERED template', async () => {
    const h = harness();
    h.rows.set('req-1', searchRow());
    await h.source.refresh('tenant-a', 'req-1');

    const authorized = await h.registry.authorize(actor(REGISTER), [candidate]);
    const entry = authorized.get(key) as AuthorizedExternalSearchSource;

    expect(entry).toBeDefined();
    // Title and snippet come from the AUTHORITATIVE row read at authorization time.
    expect(entry.title).toBe('E-1042 — مرخصی استحقاقی');
    expect(entry.snippetFields).toEqual([
      'مرخصی استحقاقی',
      '2026-03-01 – 2026-03-05',
      'PENDING',
    ]);
    expect(entry.timestamp).toEqual(new Date('2026-03-02T09:30:00.000Z'));
    // The href is the PLATFORM's, composed from the descriptor — HR never supplied a URL, and the
    // destination is the real leave workspace HR's navigation points at.
    expect(entry.navigation).toEqual({ href: '/home/hr/leave' });
  });

  it('asks HR ONCE per batch, for the ACTOR’S tenant — never once per candidate', async () => {
    const h = harness();
    h.rows.set('req-1', searchRow());
    h.rows.set('req-2', searchRow({ id: 'req-2', employeeId: 'emp-2' }));

    await h.registry.authorize(actor(REGISTER), [
      candidate,
      { sourceKey: 'hr.leave-request', entityId: 'req-2' },
    ]);

    // ONE authorization call for the whole source, ONE row read, and no identity resolution at all
    // for the register scope.
    expect(h.leave.findRequestSearchRows).toHaveBeenCalledTimes(1);
    expect(h.leave.findRequestSearchRows).toHaveBeenCalledWith('tenant-a', ['req-1', 'req-2']);
    expect(h.employees.listByIdentityUserId).not.toHaveBeenCalled();
  });

  it('(6) another TENANT cannot retrieve it, even though the index row exists', async () => {
    const h = harness();
    h.rows.set('req-1', searchRow());
    await h.source.refresh('tenant-a', 'req-1');

    const authorized = await h.registry.authorize(
      actor(REGISTER, { tenantId: 'tenant-b' }),
      [candidate]
    );

    expect(authorized.size).toBe(0);
    // The row is still indexed for tenant-a: this is a scope, not a purge.
    expect(h.writer.rows).toHaveLength(1);
  });

  it('(7) an actor with NO leave read permission gets no entry — no title, no snippet', async () => {
    const h = harness();
    h.rows.set('req-1', searchRow());
    await h.source.refresh('tenant-a', 'req-1');
    // Counted from HERE: the refresh above read the row legitimately; the QUESTION must not.
    h.leave.findRequestSearchRows.mockClear();

    const authorized = await h.registry.authorize(
      actor([Permissions.HR_LEAVE_MANAGE, Permissions.HR_LEAVE_APPROVE]),
      [candidate]
    );

    expect(authorized.size).toBe(0);
    // The refusal happened BEFORE any row was read: an unreadable candidate costs no query.
    expect(h.leave.findRequestSearchRows).not.toHaveBeenCalled();
  });

  it('(7) a SELF-scope actor cannot retrieve a colleague’s request', async () => {
    const h = harness();
    h.rows.set('req-1', searchRow({ employeeId: 'emp-2' }));
    h.linked.set('user-1', ['emp-1']);
    await h.source.refresh('tenant-a', 'req-1');

    const authorized = await h.registry.authorize(actor(SELF), [candidate]);

    expect(authorized.size).toBe(0);
  });

  it('(7) a TEAM-scope manager retrieves a DIRECT REPORT’s request and nothing else', async () => {
    const h = harness();
    h.rows.set('req-1', searchRow({ employeeId: 'emp-report' }));
    h.rows.set('req-9', searchRow({ id: 'req-9', employeeId: 'emp-stranger' }));
    h.linked.set('user-1', ['emp-manager']);
    h.reports.set('emp-manager', ['emp-report']);

    const authorized = await h.registry.authorize(actor(TEAM), [
      candidate,
      { sourceKey: 'hr.leave-request', entityId: 'req-9' },
    ]);

    expect([...authorized.keys()]).toEqual([key]);
  });

  it('a source this runtime never registered exposes NOTHING (no HR composed)', async () => {
    const h = harness();
    h.rows.set('req-1', searchRow());

    // The registry is the arbiter: an unregistered key contributes no weight and no answer, which
    // is what "this runtime does not serve HR" means at query time.
    const authorized = await h.registry.authorize(actor(REGISTER), [
      { sourceKey: 'hr.mission-request', entityId: 'req-1' },
    ]);

    expect(authorized.size).toBe(0);
    expect(h.employees.listByIdentityUserId).not.toHaveBeenCalled();
  });

  it('a repository FAILURE drops the whole source rather than exposing anything', async () => {
    const h = harness();
    h.rows.set('req-1', searchRow());
    await h.source.refresh('tenant-a', 'req-1');
    h.leave.findRequestSearchRows.mockRejectedValue(new Error('hr_db down'));

    const authorized = await h.registry.authorize(actor(REGISTER), [candidate]);

    // Fail-closed at the PLATFORM level: the throw is caught, logged under the source key, and the
    // source contributes nothing — a row never becomes a result without its authorization check.
    expect(authorized.size).toBe(0);
  });

  it('a stale index row for a DELETED request is dropped, and nothing is surfaced', async () => {
    const h = harness();
    h.rows.set('req-1', searchRow());
    await h.source.refresh('tenant-a', 'req-1');
    h.rows.delete('req-1');

    const authorized = await h.registry.authorize(actor(REGISTER), [candidate]);

    expect(authorized.size).toBe(0);
  });

  /**
   * PHASE SEARCH-ENTITLEMENT — the availability gate, through the REAL registry.
   *
   * WHAT IS REAL HERE: the registry, the contract validators, HR's adapter and the descriptor its
   * constructor registers (so the metadata cannot be hidden), the platform's normalization, and
   * the REAL `mergeCandidates` with the REAL weight class. The only double is the DECISION, for
   * the reason stated at `fakeEntitlement`.
   *
   * WHAT IT PROVES, one sentence each: the requirement is DECLARED (so the gate has something to
   * ask), an unprovisioned tenancy is excluded at BOTH levels, a granted tenancy is unrestricted,
   * and — the regression — with the metadata or the gate removed the candidate SURVIVES the merge,
   * which the last test fails on.
   */
  describe('the source-availability gate', () => {
    it('DECLARES hr + leave on the registered descriptor, and ASKS exactly that pair', async () => {
      const h = harness();

      // The descriptor the PLATFORM accepted, read back from the registry rather than from the
      // adapter: what the gate consults is what registration stored.
      //
      // `identifierFormats` is not an entitlement claim and the gate never reads it — it is the
      // declaration that lets a recognised employee code constrain this namespace (PHASE
      // IDENTIFIER-HARDENING). It is asserted here so that dropping it is a failing test rather than
      // a silent return of the "four strangers for one nonexistent code" defect.
      expect(h.registry.list()).toEqual([
        {
          key: 'hr.leave-request',
          ownerModuleId: 'hr',
          weightClass: 'PRIMARY',
          routeTemplate: '/home/hr/leave',
          requiredModuleId: 'hr',
          requiredFeatureId: 'leave',
          identifierFormats: ['hr-code'],
        },
      ]);

      // And the registry answers the QUERY PATH's question with that declaration, once per format.
      expect(h.registry.identifierSourceKeys('hr-code')).toEqual(['hr.leave-request']);
      expect(h.registry.identifierSourceKeys('ticket-tracking-number')).toEqual([]);

      expect((await h.registry.availableSourceKeys()).has('hr.leave-request')).toBe(true);
      expect(h.entitlement.asked).toEqual([{ moduleId: 'hr', featureId: 'leave' }]);
    });

    it('EXCLUDES the source when the tenancy does not HOLD the Leave feature', async () => {
      const h = harness({ entitlement: fakeEntitlement({ features: [] }) });
      h.rows.set('req-1', searchRow());

      // The row stays INDEXED: a projection is a cache, and revoking a feature is not a purge. The
      // gate is what makes it unreachable, not the absence of an index row.
      await h.source.refresh('tenant-a', 'req-1');
      expect(h.writer.rows).toHaveLength(1);

      expect((await h.registry.availableSourceKeys()).has('hr.leave-request')).toBe(false);
    });

    it('EXCLUDES the source when the HR MODULE itself is not enabled', async () => {
      const h = harness({ entitlement: fakeEntitlement({ modules: [] }) });

      expect((await h.registry.availableSourceKeys()).has('hr.leave-request')).toBe(false);
    });

    it('does NOT restrict a tenancy that holds the feature — the gate is not a block', async () => {
      const h = harness();

      expect([...(await h.registry.availableSourceKeys())]).toEqual(['hr.leave-request']);
    });
    it('REGRESSION: the gate removes the candidate at the MERGE, before any authorization', async () => {
      // What the retrieval arm would hand to `assemble`: one EXTERNAL candidate of this source.
      const retrieved: RetrievedCandidate[] = [
        {
          sourceType: 'EXTERNAL',
          sourceKey: 'hr.leave-request',
          sourceId: 'req-1',
          tenantId: 'tenant-a',
          score: 0.9,
        },
      ];

      // EXACTLY what `SearchService.assemble` does, with the REAL merge and the REAL weight class:
      // the availability set becomes the weight resolver, whose `null` already means EXCLUDE.
      const mergeFor = async (h: ReturnType<typeof harness>) => {
        const available = await h.registry.availableSourceKeys();
        const weights = (sourceKey: string) =>
          available.has(sourceKey) ? h.registry.weightMultiplier(sourceKey) : null;

        return mergeCandidates(retrieved, [], SEARCH_MODE.LEXICAL, weights);
      };

      // Unprovisioned: the candidate never survives the merge, so it spends no page slot, no
      // candidate budget and no adapter call — this is the assertion that fails if the descriptor
      // metadata is dropped, because the source would then count as unconditionally available.
      expect(
        await mergeFor(harness({ entitlement: fakeEntitlement({ features: [] }) }))
      ).toEqual([]);

      // Provisioned: the SAME candidate is ranked exactly as it was before this phase existed.
      const merged = await mergeFor(harness());

      expect(merged).toHaveLength(1);
      expect(merged[0].sourceKey).toBe('hr.leave-request');
      expect(merged[0].score).toBeGreaterThan(0);
    });
  });

});


