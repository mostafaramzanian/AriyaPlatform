import type {
  FinancialConfigurationVersion,
  FinancialDimensionConfiguration,
  FinancialDimensionLevel,
} from '../../../generated/financial-client';
import { FINANCIAL_SETTINGS_ERROR } from '../settings/settings';
import { FINANCIAL_DIMENSION_SCOPE } from './dimension';
import type { FinancialDimensionPayloadWrite } from './dimension';
import { FinancialDimensionRepository, toLevelInput } from './dimension.repository';
import type { FinancialDimensionRecord } from './dimension.repository';

/**
 * FS-2B / STAGE 3 — THE DIMENSION REPOSITORY: the SQL's CONTRACT, proved against a hand-written fake client.
 *
 * WHAT THIS FILE CAN AND CANNOT PROVE
 * -----------------------------------
 * It proves what a reviewer must be able to read off the code without a database: that EVERY query carries the
 * tenant AND the `ANALYTICAL_DIMENSIONS` scope, that every write runs inside `$transaction`, that the audit row
 * is written FIRST inside it, that a create mints the identities nobody named and KEEPS the ones somebody did,
 * that a replacement deletes and re-inserts inside ONE act, that a compare-and-set tells «stale» from «not
 * yours», and that a constraint violation becomes the typed code the plan names — while an unattributable error
 * is rethrown rather than relabelled.
 *
 * IT CANNOT PROVE THE DATABASE, and it must not be read as if it did. That the composite `(tenant, config, id)`
 * keys really refuse a foreign parent, that `FinancialDimLevel_tenantId_dimConfigId_ordinal_key` really fires,
 * that the `versionScope` CHECK really pins a payload to a dimension version, and that a rolled-back ladder
 * leaves neither a rung nor an audit row are facts of PostgreSQL. They are measured against a DISPOSABLE
 * instance — the method the Stage 3 report's LAB section describes — and NOT asserted here: a fake client that
 * "confirms" a constraint is a mock agreeing with itself.
 *
 * THE FAKE IS DELIBERATELY THIN, and it is the SAME harness `chart.repository.spec.ts` uses, because a second
 * harness would be a second opinion about what "transactional" means. One recording spy per method, and a
 * `$transaction` that runs the callback with a SECOND client whose calls are marked as transactional. Nothing in
 * the repository is stubbed out; it runs for real against these objects.
 */

interface RecordedCall {
  model: string;
  method: string;
  args: Record<string, unknown>;
  onTransaction: boolean;
}

const MODELS = [
  'financialConfigurationVersion',
  'financialDimensionConfiguration',
  'financialDimensionLevelIdentity',
  'financialDimensionLevel',
  'financialDimensionValue',
  // A chart-owned table, read here on purpose: "who depends on this identity" is answered by the rule matrix.
  'financialAccountDimensionRule',
  'auditOutbox',
] as const;

const METHODS = [
  'findFirst',
  'findMany',
  'findFirstOrThrow',
  'create',
  'createMany',
  'update',
  'updateMany',
  'deleteMany',
  'upsert',
  'aggregate',
] as const;

type FakeClient = Record<string, Record<string, jest.Mock>>;

/**
 * A client whose delegates are jest spies, PLUS a recording VIEW of the same object — and the difference
 * between the two is the whole trick.
 *
 * The repository is given the VIEW: every call it makes is appended to the ordered log and then forwarded to
 * the jest spy, which is what the tests stub (`mockResolvedValue`) and assert on (`mock.calls`). If the
 * repository were given the spies directly, stubbing one would REPLACE the recording implementation and the
 * ORDER — the one thing this suite needs to prove about the audit row — would silently stop being recorded for
 * every method a test configured.
 *
 * TWO CLIENTS ARE BUILT FROM THE SAME SHAPE — the root client and the transaction client — and each view marks
 * which one it is, which is how "the ladder is written on the TRANSACTION client" is asserted.
 */
function makeClient(
  calls: RecordedCall[],
  onTransaction: boolean
): { spies: FakeClient; view: FakeClient } {
  const spies: FakeClient = {};
  for (const model of MODELS) {
    const delegate: Record<string, jest.Mock> = {};
    for (const method of METHODS) delegate[method] = jest.fn(() => Promise.resolve(undefined));
    spies[model] = delegate;
  }

  const view = new Proxy(spies, {
    get(target: FakeClient, model: string) {
      const delegate = target[model];
      if (delegate === undefined) return undefined;
      return new Proxy(delegate, {
        get(spiesOfModel: Record<string, jest.Mock>, method: string) {
          const original = spiesOfModel[method];
          if (original === undefined) return undefined;
          return (args: Record<string, unknown> = {}) => {
            calls.push({ model, method, args, onTransaction });
            return original(args);
          };
        },
      });
    },
  }) as FakeClient;

  return { spies, view };
}

interface FakePrisma {
  /** What the repository is given: the recording view of both clients. */
  prisma: FakeClient;
  /** The spies behind the views — what the tests configure and assert on. */
  root: FakeClient;
  tx: FakeClient;
  calls: RecordedCall[];
  $transaction: jest.Mock;
  /** The TRANSACTION client's `$queryRaw` — the row lock's `FOR UPDATE` read, stubbed per test. */
  queryRaw: jest.Mock;
}

function makePrisma(): FakePrisma {
  const calls: RecordedCall[] = [];
  const root = makeClient(calls, false);
  const transactional = makeClient(calls, true);
  const $transaction = jest.fn(async (run: (client: FakeClient) => Promise<unknown>) => {
    calls.push({ model: '$transaction', method: 'run', args: {}, onTransaction: false });
    return run(transactional.view);
  });
  /**
   * `$queryRaw` IS NOT A MODEL DELEGATE, so `makeClient` does not build it. The repository's one raw statement is
   * the version row's `SELECT ... FOR UPDATE` — the F-S5-2a lock — and a tagged template reaches a function as
   * `(strings, ...values)`, which is what this records. It answers `DRAFT` by default, so every test that is not
   * ABOUT the lock runs the replace to completion as before.
   */
  const queryRaw = jest.fn(() =>
    Promise.resolve([{ id: VERSION_ID, status: 'DRAFT' }] as Array<{ id: string; status: string }>)
  );
  const rawQuery =
    (onTransaction: boolean) =>
    (strings: TemplateStringsArray, ...values: unknown[]) => {
      calls.push({
        model: '$queryRaw',
        method: 'lock',
        args: { sql: strings.join('?'), values },
        onTransaction,
      });
      return queryRaw();
    };
  (root.view as unknown as Record<string, unknown>).$transaction = $transaction;
  (root.view as unknown as Record<string, unknown>).$queryRaw = rawQuery(false);
  (transactional.view as unknown as Record<string, unknown>).$queryRaw = rawQuery(true);
  return {
    prisma: root.view,
    root: root.spies,
    tx: transactional.spies,
    calls,
    $transaction,
    queryRaw,
  };
}

/** The spy for one model+method — the object a test configures and asserts on. */
function spyOf(fake: FakePrisma, model: string, method: string, onTransaction = false): jest.Mock {
  const client = onTransaction ? fake.tx : fake.root;
  return client[model][method];
}

/** The repository under test, given the fake client. */
function repositoryOver(fake: FakePrisma): FinancialDimensionRepository {
  return new FinancialDimensionRepository(fake.prisma as never);
}

/** The order in which models were touched, so "the audit row is FIRST" can be asserted. */
function touched(fake: FakePrisma): string[] {
  return fake.calls.map((call) => `${call.model}.${call.method}`);
}

/** The calls made in the run, without the marker that records the transaction itself. */
function withoutTransactionMarker(fake: FakePrisma): RecordedCall[] {
  return fake.calls.filter((call) => call.model !== '$transaction');
}

/* ------------------------------------------------------------------------------------------------
 * Fixtures
 * ---------------------------------------------------------------------------------------------- */

const TENANT = 'tenant-a';
const OTHER_TENANT = 'tenant-b';
const VERSION_ID = 'aaaaaaaa-0000-4000-8000-000000000001';
const CONFIG_ID = 'bbbbbbbb-0000-4000-8000-000000000001';
const IDENTITY_1 = 'cccccccc-0000-4000-8000-000000000001';
const IDENTITY_2 = 'cccccccc-1111-4000-8000-000000000001';
const MINTED_IDENTITY = 'cccccccc-2222-4000-8000-000000000001';
const LEVEL_1 = 'eeeeeeee-0000-4000-8000-000000000001';
const LEVEL_2 = 'eeeeeeee-1111-4000-8000-000000000001';
const NOW = new Date('2026-11-12T08:00:00.000Z');
const LATER = new Date('2026-11-12T09:30:00.000Z');
const OUTBOX = {
  tenantId: TENANT,
  auditId: 'audit-1',
  payload: { action: 'configuration.create' },
};

/** A version row, so each test states only the field it is about. */
function versionRow(
  overrides: Partial<FinancialConfigurationVersion> = {}
): FinancialConfigurationVersion {
  return {
    // ADR-0007 `§P§17-A` — the Book axis on the fixture, as the TENANT's own version (`null` pair).
    bookLegalEntityId: null,
    bookFramework: null,
    returnToTenantFrom: null,

    id: VERSION_ID,
    tenantId: TENANT,
    scope: FINANCIAL_DIMENSION_SCOPE,
    versionNumber: 1,
    status: 'DRAFT',
    effectiveFrom: null,
    effectiveTo: null,
    supersededById: null,
    notes: null,
    createdByUserId: null,
    createdAt: NOW,
    updatedAt: NOW,
    validatedAt: null,
    validatedByUserId: null,
    publishedAt: null,
    publishedByUserId: null,
    archivedAt: null,
    archivedByUserId: null,
    // ADR-0007 `§P§17-E` — the approval surface, `null` on a fixture that has not been approved.
    approvedAt: null,
    approvedByUserId: null,
    ...overrides,
  };
}

/** The payload row, 1:1 with its version. */
function payloadRow(
  overrides: Partial<FinancialDimensionConfiguration> = {}
): FinancialDimensionConfiguration {
  return {
    id: CONFIG_ID,
    tenantId: TENANT,
    versionId: VERSION_ID,
    versionScope: FINANCIAL_DIMENSION_SCOPE,
    levelCeiling: 2,
    notes: null,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

/** One rung, pointing at the identity it is a statement about. */
function levelRow(overrides: Partial<FinancialDimensionLevel> = {}): FinancialDimensionLevel {
  return {
    id: LEVEL_1,
    tenantId: TENANT,
    dimensionConfigurationId: CONFIG_ID,
    versionId: VERSION_ID,
    levelIdentityId: IDENTITY_1,
    ordinal: 1,
    code: '1',
    title: 'مرکز هزینه',
    valueKind: 'COST_CENTER',
    parentLevelId: null,
    selfHierarchical: false,
    isActive: true,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

/** What `loadVersion` returns: the version, its payload and its ladder, in one record. */
function recordRow(overrides: Partial<FinancialDimensionRecord> = {}): FinancialDimensionRecord {
  return {
    version: versionRow(),
    payload: payloadRow(),
    levels: [levelRow()],
    ...overrides,
  };
}

/** The write payload a create or a replace hands the repository. */
function payloadWrite(
  overrides: Partial<FinancialDimensionPayloadWrite> = {}
): FinancialDimensionPayloadWrite {
  return {
    levelCeiling: 2,
    notes: null,
    levels: [
      { ordinal: 1, code: '1', title: 'مرکز هزینه', valueKind: 'COST_CENTER' },
      { ordinal: 2, code: '11', title: 'پروژه', valueKind: 'PROJECT', parentOrdinal: 1 },
    ],
    ...overrides,
  };
}

/** The `include` shape a loaded version has: the payload, then its ladder by ordinal. */
function versionWithPayload(levels: FinancialDimensionLevel[]): unknown {
  const record = recordRow({ levels });
  return { ...record.version, dimensionPayloads: [{ ...record.payload, levels }] };
}

/* ------------------------------------------------------------------------------------------------
 * Reads — tenant-scoped, and one answer for every cause of "no such version"
 * ---------------------------------------------------------------------------------------------- */

describe('FinancialDimensionRepository — loadVersion', () => {
  it('reads ONE version row scoped by tenant AND scope, with the payload and its ladder in one include', () => {
    const fake = makePrisma();
    const levels = [
      levelRow(),
      levelRow({ id: LEVEL_2, ordinal: 2, code: '11', parentLevelId: LEVEL_1 }),
    ];
    spyOf(fake, 'financialConfigurationVersion', 'findFirst').mockResolvedValue(
      versionWithPayload(levels)
    );

    return repositoryOver(fake)
      .loadVersion(TENANT, VERSION_ID)
      .then((record) => {
        expect(spyOf(fake, 'financialConfigurationVersion', 'findFirst')).toHaveBeenCalledWith({
          where: { tenantId: TENANT, id: VERSION_ID, scope: FINANCIAL_DIMENSION_SCOPE },
          include: { dimensionPayloads: { include: { levels: { orderBy: { ordinal: 'asc' } } } } },
        });
        expect(record?.payload.id).toBe(CONFIG_ID);
        expect(record?.levels.map((row) => row.id)).toEqual([LEVEL_1, LEVEL_2]);
        expect(record?.version.scope).toBe(FINANCIAL_DIMENSION_SCOPE);
      });
  });

  it('answers `null` for an absent id, a foreign tenant\u2019s id and another scope\u2019s id — ONE answer for three causes', async () => {
    const fake = makePrisma();
    spyOf(fake, 'financialConfigurationVersion', 'findFirst').mockResolvedValue(null);

    await expect(repositoryOver(fake).loadVersion(TENANT, VERSION_ID)).resolves.toBeNull();
    await expect(repositoryOver(fake).loadVersion(OTHER_TENANT, VERSION_ID)).resolves.toBeNull();
    await expect(repositoryOver(fake).loadVersion(TENANT, 'not-a-uuid')).resolves.toBeNull();
  });

  it('never lets the caller-supplied tenant replace the query\u2019s own tenant predicate', async () => {
    const fake = makePrisma();
    spyOf(fake, 'financialConfigurationVersion', 'findFirst').mockResolvedValue(null);

    await repositoryOver(fake).loadVersion(OTHER_TENANT, VERSION_ID);

    const [args] = spyOf(fake, 'financialConfigurationVersion', 'findFirst').mock.calls[0] as [
      { where: { tenantId: string } },
    ];
    expect(args.where.tenantId).toBe(OTHER_TENANT);
    expect(args.where.tenantId).not.toBe(TENANT);
  });

  it('answers `null` when the version exists but carries NO payload row — never an empty ladder', async () => {
    const fake = makePrisma();
    spyOf(fake, 'financialConfigurationVersion', 'findFirst').mockResolvedValue({
      ...versionRow(),
      dimensionPayloads: [],
    });

    await expect(repositoryOver(fake).loadVersion(TENANT, VERSION_ID)).resolves.toBeNull();
  });

  it('uses the CALLER\u2019S transaction client when one is supplied, and never falls back to the root client', async () => {
    const fake = makePrisma();
    spyOf(fake, 'financialConfigurationVersion', 'findFirst', true).mockResolvedValue(
      versionWithPayload([levelRow()])
    );
    const repository = repositoryOver(fake);

    const record = await repository.loadVersion(TENANT, VERSION_ID, fake.tx as never);

    expect(record?.payload.id).toBe(CONFIG_ID);
    expect(spyOf(fake, 'financialConfigurationVersion', 'findFirst', true)).toHaveBeenCalledTimes(
      1
    );
    expect(spyOf(fake, 'financialConfigurationVersion', 'findFirst')).not.toHaveBeenCalled();
  });
});

describe('FinancialDimensionRepository — findVersion / findDraft', () => {
  it('reads the version row ALONE, tenant- and scope-scoped, without loading a payload it would not use', async () => {
    const fake = makePrisma();
    spyOf(fake, 'financialConfigurationVersion', 'findFirst').mockResolvedValue(versionRow());

    const version = await repositoryOver(fake).findVersion(TENANT, VERSION_ID);

    expect(version?.id).toBe(VERSION_ID);
    expect(spyOf(fake, 'financialConfigurationVersion', 'findFirst')).toHaveBeenCalledWith({
      where: { tenantId: TENANT, id: VERSION_ID, scope: FINANCIAL_DIMENSION_SCOPE },
    });
  });

  it('finds the tenant\u2019s open draft for THIS scope only, newest first', async () => {
    const fake = makePrisma();
    spyOf(fake, 'financialConfigurationVersion', 'findFirst').mockResolvedValue(versionRow());

    await repositoryOver(fake).findDraft(TENANT);

    expect(spyOf(fake, 'financialConfigurationVersion', 'findFirst')).toHaveBeenCalledWith({
      where: { tenantId: TENANT, scope: FINANCIAL_DIMENSION_SCOPE, status: 'DRAFT' },
      orderBy: { versionNumber: 'desc' },
    });
  });

  it('answers `null` rather than an empty object when the tenant has no draft', async () => {
    const fake = makePrisma();
    spyOf(fake, 'financialConfigurationVersion', 'findFirst').mockResolvedValue(null);

    await expect(repositoryOver(fake).findDraft(TENANT)).resolves.toBeNull();
  });
});

/* ------------------------------------------------------------------------------------------------
 * createDraft — a version, a payload, the identities and a ladder are ONE act
 * ---------------------------------------------------------------------------------------------- */

describe('FinancialDimensionRepository — createDraft', () => {
  /**
   * The write a create performs and the reload that closes it: `MAX(version_number)` is 4, so the new version
   * is 5; one identity is minted; and the reload returns the ladder the write just produced — read through the
   * SAME transaction client, not the root one.
   */
  function stubCreate(fake: FakePrisma, levels: FinancialDimensionLevel[]): void {
    spyOf(fake, 'financialConfigurationVersion', 'aggregate', true).mockResolvedValue({
      _max: { versionNumber: 4 },
    });
    spyOf(fake, 'financialDimensionConfiguration', 'create', true).mockResolvedValue({
      id: CONFIG_ID,
    });
    spyOf(fake, 'financialDimensionLevelIdentity', 'create', true).mockResolvedValue({
      id: MINTED_IDENTITY,
    });
    spyOf(fake, 'financialDimensionLevel', 'create', true)
      .mockResolvedValueOnce({ id: LEVEL_1 })
      .mockResolvedValueOnce({ id: LEVEL_2 });
    spyOf(fake, 'financialConfigurationVersion', 'findFirst', true).mockResolvedValue(
      versionWithPayload(levels)
    );
  }

  it('opens ONE transaction, writes the audit row FIRST in it, and touches no root-client delegate', async () => {
    const fake = makePrisma();
    stubCreate(fake, [levelRow()]);

    await repositoryOver(fake).createDraft(TENANT, 'user-1', VERSION_ID, payloadWrite(), OUTBOX);

    expect(fake.$transaction).toHaveBeenCalledTimes(1);
    expect(fake.calls[0].model).toBe('$transaction');
    const business = touched(fake).filter((name) => name !== '$transaction.run');
    expect(business[0]).toBe('auditOutbox.create');
    for (const call of withoutTransactionMarker(fake)) expect(call.onTransaction).toBe(true);
  });

  it('numbers the version inside the SCOPE and creates it as a DRAFT dimension version', async () => {
    const fake = makePrisma();
    stubCreate(fake, [levelRow()]);

    await repositoryOver(fake).createDraft(TENANT, 'user-1', VERSION_ID, payloadWrite(), OUTBOX);

    expect(spyOf(fake, 'financialConfigurationVersion', 'aggregate', true)).toHaveBeenCalledWith({
      where: { tenantId: TENANT, scope: FINANCIAL_DIMENSION_SCOPE },
      _max: { versionNumber: true },
    });
    const [args] = spyOf(fake, 'financialConfigurationVersion', 'create', true).mock.calls[0] as [
      { data: Record<string, unknown> },
    ];
    expect(args.data).toMatchObject({
      id: VERSION_ID,
      tenantId: TENANT,
      scope: FINANCIAL_DIMENSION_SCOPE,
      versionNumber: 5,
      status: 'DRAFT',
      createdByUserId: 'user-1',
    });
  });

  it('mints an identity for a level that names none, and KEEPS the identity a level states', async () => {
    const fake = makePrisma();
    stubCreate(fake, [levelRow()]);
    const payload = payloadWrite({
      levels: [
        { ordinal: 1, code: '1', title: 'مرکز هزینه', valueKind: 'COST_CENTER' },
        {
          ordinal: 2,
          code: '11',
          title: 'پروژه',
          valueKind: 'PROJECT',
          levelIdentityId: IDENTITY_2,
        },
      ],
    });

    await repositoryOver(fake).createDraft(TENANT, 'user-1', VERSION_ID, payload, OUTBOX);

    expect(spyOf(fake, 'financialDimensionLevelIdentity', 'create', true)).toHaveBeenCalledTimes(1);
    expect(spyOf(fake, 'financialDimensionLevelIdentity', 'create', true)).toHaveBeenCalledWith({
      data: { tenantId: TENANT, createdByUserId: 'user-1' },
      select: { id: true },
    });
    const created = spyOf(fake, 'financialDimensionLevel', 'create', true).mock.calls.map(
      (call) => (call[0] as { data: { levelIdentityId: string } }).data.levelIdentityId
    );
    expect(created).toEqual([MINTED_IDENTITY, IDENTITY_2]);
  });

  it('writes the payload row 1:1 with its version — tenant, version, ceiling and notes — before any rung', async () => {
    const fake = makePrisma();
    stubCreate(fake, [levelRow()]);

    await repositoryOver(fake).createDraft(
      TENANT,
      'user-1',
      VERSION_ID,
      payloadWrite({ levelCeiling: 3, notes: 'یادداشت' }),
      OUTBOX
    );

    expect(spyOf(fake, 'financialDimensionConfiguration', 'create', true)).toHaveBeenCalledWith({
      data: { tenantId: TENANT, versionId: VERSION_ID, levelCeiling: 3, notes: 'یادداشت' },
      select: { id: true },
    });
    const order = touched(fake);
    expect(order.indexOf('financialDimensionConfiguration.create')).toBeLessThan(
      order.indexOf('financialDimensionLevel.create')
    );
  });

  it('sets every parent in a SECOND pass, addressed by the ordinal the caller stated', async () => {
    const fake = makePrisma();
    stubCreate(fake, [levelRow()]);

    await repositoryOver(fake).createDraft(TENANT, 'user-1', VERSION_ID, payloadWrite(), OUTBOX);

    expect(spyOf(fake, 'financialDimensionLevel', 'update', true)).toHaveBeenCalledWith({
      where: {
        tenantId_dimensionConfigurationId_id: {
          tenantId: TENANT,
          dimensionConfigurationId: CONFIG_ID,
          id: LEVEL_2,
        },
      },
      data: { parentLevelId: LEVEL_1 },
    });
    const order = touched(fake);
    expect(order.indexOf('financialDimensionLevel.create')).toBeLessThan(
      order.indexOf('financialDimensionLevel.update')
    );
  });

  it('SKIPS a parent ordinal that no rung of the payload states, rather than guessing a parent', async () => {
    const fake = makePrisma();
    stubCreate(fake, [levelRow()]);

    await repositoryOver(fake).createDraft(
      TENANT,
      'user-1',
      VERSION_ID,
      payloadWrite({
        levels: [
          { ordinal: 1, code: '1', title: 'مرکز هزینه', valueKind: 'COST_CENTER' },
          { ordinal: 2, code: '11', title: 'پروژه', valueKind: 'PROJECT', parentOrdinal: 5 },
        ],
      }),
      OUTBOX
    );

    expect(spyOf(fake, 'financialDimensionLevel', 'update', true)).not.toHaveBeenCalled();
  });

  it('maps the open-draft index to FS-1\u2019s DRAFT_EXISTS by its NAME, naming no draft id it cannot know', async () => {
    const fake = makePrisma();
    stubCreate(fake, [levelRow()]);
    const violation = Object.assign(
      new Error(
        'Unique constraint failed on the constraint: `FinancialConfigurationVersion_open_draft_key`'
      ),
      { code: 'P2002', meta: { target: null } }
    );
    spyOf(fake, 'financialConfigurationVersion', 'create', true).mockRejectedValue(violation);

    await expect(
      repositoryOver(fake).createDraft(TENANT, 'user-1', VERSION_ID, payloadWrite(), OUTBOX)
    ).rejects.toMatchObject({
      response: { code: FINANCIAL_SETTINGS_ERROR.DRAFT_EXISTS, statusCode: 409 },
    });
  });

  /**
   * F5 — THE SHAPE A REAL POSTGRESQL DRIVER PRODUCES, copied from the Stage 3 lab's own capture rather than
   * from what this file's author expected: `meta.target` holds the COLUMNS the index covers, and the index name
   * appears nowhere in the error at all. Before this case existed, the classifier was inert on the very path it
   * exists for and the raw `P2002` escaped as a 500 instead of §6.3's 409.
   */
  it('maps the open-draft index to FS-1\u2019s DRAFT_EXISTS from the COLUMNS alone (the real PostgreSQL shape, F5)', async () => {
    const fake = makePrisma();
    stubCreate(fake, [levelRow()]);
    // THE SHAPE IS THE LAB'S SHAPE, RESTATED FOR THE BOOK-AWARE INDEX: the Stage 3 lab captured
    // `('tenant_id','scope')`, which is what the index covered BEFORE ADR-0007 `§P§17-A` recreated it
    // with `book_legal_entity_id` and `book_framework`. The finding is unchanged and is the point of the
    // test — the name appears nowhere and the COLUMNS decide — so only the column list moved.
    const violation = Object.assign(
      new Error(
        'Invalid `prisma.financialConfigurationVersion.create()` invocation in ...\n' +
          'Unique constraint failed on the fields: (`tenant_id`,`scope`,`book_legal_entity_id`,`book_framework`)'
      ),
      {
        code: 'P2002',
        meta: {
          modelName: 'FinancialConfigurationVersion',
          target: ['tenant_id', 'scope', 'book_legal_entity_id', 'book_framework'],
        },
      }
    );
    spyOf(fake, 'financialConfigurationVersion', 'create', true).mockRejectedValue(violation);

    await expect(
      repositoryOver(fake).createDraft(TENANT, 'user-1', VERSION_ID, payloadWrite(), OUTBOX)
    ).rejects.toMatchObject({
      response: { code: FINANCIAL_SETTINGS_ERROR.DRAFT_EXISTS, statusCode: 409 },
    });
  });

  it('reads that target as a SET, so the order the driver lists the columns in cannot decide the attribution', async () => {
    const fake = makePrisma();
    stubCreate(fake, [levelRow()]);
    const violation = Object.assign(
      new Error('Unique constraint failed on the fields: (`scope`,`tenant_id`)'),
      {
        code: 'P2002',
        meta: {
          target: ['scope', 'tenant_id', 'book_legal_entity_id', 'book_framework'],
        },
      }
    );
    spyOf(fake, 'financialConfigurationVersion', 'create', true).mockRejectedValue(violation);

    await expect(
      repositoryOver(fake).createDraft(TENANT, 'user-1', VERSION_ID, payloadWrite(), OUTBOX)
    ).rejects.toMatchObject({
      response: { code: FINANCIAL_SETTINGS_ERROR.DRAFT_EXISTS, statusCode: 409 },
    });
  });

  it('leaves a P2002 with NO usable metadata alone — an unattributable refusal is never relabelled', async () => {
    const fake = makePrisma();
    stubCreate(fake, [levelRow()]);
    const opaque = Object.assign(new Error('Unique constraint failed'), {
      code: 'P2002',
      meta: {},
    });
    spyOf(fake, 'financialConfigurationVersion', 'create', true).mockRejectedValue(opaque);

    await expect(
      repositoryOver(fake).createDraft(TENANT, 'user-1', VERSION_ID, payloadWrite(), OUTBOX)
    ).rejects.toBe(opaque);
  });

  it('leaves a FIELDS-form violation of ANOTHER index alone — only the draft index has a name this mapper knows', async () => {
    // The "other index" is the FIVE-column version-number key: ADR-0007 `§P§17-A` made it book-aware, so
    // the pre-amendment three-column shape this test used is no longer any index's column set — and the
    // point of the test is that a violation of an index this mapper does NOT own travels unchanged.
    const fake = makePrisma();
    stubCreate(fake, [levelRow()]);
    const other = Object.assign(
      new Error(
        'Unique constraint failed on the fields: (`tenant_id`,`scope`,`version_number`,`book_legal_entity_id`,`book_framework`)'
      ),
      {
        code: 'P2002',
        meta: {
          target: [
            'tenant_id',
            'scope',
            'version_number',
            'book_legal_entity_id',
            'book_framework',
          ],
        },
      }
    );
    spyOf(fake, 'financialConfigurationVersion', 'create', true).mockRejectedValue(other);

    await expect(
      repositoryOver(fake).createDraft(TENANT, 'user-1', VERSION_ID, payloadWrite(), OUTBOX)
    ).rejects.toBe(other);
  });

  it('recognizes the draft index when the driver names it inside `meta.target` instead of the message', async () => {
    const fake = makePrisma();
    stubCreate(fake, [levelRow()]);
    const violation = Object.assign(new Error('Unique constraint failed'), {
      code: 'P2002',
      meta: { target: ['FinancialConfigurationVersion_open_draft_key'] },
    });
    spyOf(fake, 'financialConfigurationVersion', 'create', true).mockRejectedValue(violation);

    await expect(
      repositoryOver(fake).createDraft(TENANT, 'user-1', VERSION_ID, payloadWrite(), OUTBOX)
    ).rejects.toMatchObject({
      response: { code: FINANCIAL_SETTINGS_ERROR.DRAFT_EXISTS, statusCode: 409 },
    });
  });

  it('rethrows an unattributable failure UNCHANGED rather than inventing a business refusal', async () => {
    const fake = makePrisma();
    stubCreate(fake, [levelRow()]);
    const broken = new Error('connection terminated unexpectedly');
    spyOf(fake, 'financialDimensionConfiguration', 'create', true).mockRejectedValue(broken);

    await expect(
      repositoryOver(fake).createDraft(TENANT, 'user-1', VERSION_ID, payloadWrite(), OUTBOX)
    ).rejects.toBe(broken);
  });

  it('returns the version loaded WHOLE inside the same transaction — payload and ladder, not a bare row', async () => {
    const fake = makePrisma();
    const levels = [
      levelRow(),
      levelRow({ id: LEVEL_2, ordinal: 2, code: '11', levelIdentityId: IDENTITY_2 }),
    ];
    stubCreate(fake, levels);

    const written = await repositoryOver(fake).createDraft(
      TENANT,
      'user-1',
      VERSION_ID,
      payloadWrite(),
      OUTBOX
    );

    expect(written.result.levels.map((row) => row.id)).toEqual([LEVEL_1, LEVEL_2]);
    expect(written.result.payload.id).toBe(CONFIG_ID);
    expect(spyOf(fake, 'financialConfigurationVersion', 'findFirst', true)).toHaveBeenCalledTimes(
      1
    );
    expect(spyOf(fake, 'financialConfigurationVersion', 'findFirst')).not.toHaveBeenCalled();
  });

  it('writes no audit row at all when the caller has nothing to record', async () => {
    const fake = makePrisma();
    stubCreate(fake, [levelRow()]);

    await repositoryOver(fake).createDraft(TENANT, 'user-1', VERSION_ID, payloadWrite());

    expect(spyOf(fake, 'auditOutbox', 'create', true)).not.toHaveBeenCalled();
    expect(touched(fake)[0]).toBe('$transaction.run');
  });

  it('stamps the tenant on EVERY write it makes, so no row can land in another tenant\u2019s data', async () => {
    const fake = makePrisma();
    stubCreate(fake, [levelRow()]);

    await repositoryOver(fake).createDraft(TENANT, 'user-1', VERSION_ID, payloadWrite(), OUTBOX);

    const tenantOf = (call: RecordedCall): unknown =>
      (call.args as { data?: { tenantId?: unknown }; where?: { tenantId?: unknown } }).data
        ?.tenantId ??
      (call.args as { where?: { tenantId?: unknown } }).where?.tenantId ??
      Object.values(
        (call.args as { where?: Record<string, { tenantId?: unknown }> }).where ?? {}
      )[0]?.tenantId;
    for (const call of withoutTransactionMarker(fake)) {
      if (call.model === '$queryRaw') {
        // THE ONE RAW CALL has no `where`: its tenant is the FIRST BOUND PARAMETER, and it is asserted as the
        // parameter it is rather than dressed up as a model delegate it is not.
        expect((call.args.values as unknown[])[0]).toBe(TENANT);
        continue;
      }
      expect(tenantOf(call)).toBe(TENANT);
    }
  });
});

/* ------------------------------------------------------------------------------------------------
 * replacePayload — a draft's payload replaced WHOLESALE, under a compare-and-set
 * ---------------------------------------------------------------------------------------------- */

describe('FinancialDimensionRepository — replacePayload', () => {
  /**
   * The version the replace loads first (tenant-scoped, with its payload), then the GUARDED payload write, the
   * delete, the re-inserted ladder and the reload that closes the act.
   *
   * `updateMany` IS THE GUARD (F-S5-2a): the replace no longer issues an unconditional `update`, so the count it
   * resolves is what decides whether the transaction continues. Every stub here answers `{ count: 1 }` — «the
   * version was still a DRAFT when the database checked» — and the tests that are ABOUT the refusal override it.
   */
  function stubReplace(
    fake: FakePrisma,
    overrides: Partial<FinancialConfigurationVersion> = {}
  ): void {
    spyOf(fake, 'financialConfigurationVersion', 'findFirst', true)
      .mockResolvedValueOnce({
        ...versionRow(overrides),
        dimensionPayloads: [{ ...payloadRow(), levels: [levelRow()] }],
      })
      .mockResolvedValue({
        ...versionRow(overrides),
        dimensionPayloads: [{ ...payloadRow(), levels: [levelRow()] }],
      });
    spyOf(fake, 'financialDimensionConfiguration', 'updateMany', true).mockResolvedValue({
      count: 1,
    });
    spyOf(fake, 'financialDimensionLevel', 'create', true)
      .mockResolvedValueOnce({ id: LEVEL_1 })
      .mockResolvedValueOnce({ id: LEVEL_2 });
    // A replace mints identities for the rungs that name none — exactly as a create does.
    spyOf(fake, 'financialDimensionLevelIdentity', 'create', true).mockResolvedValue({
      id: MINTED_IDENTITY,
    });
  }

  it('answers `null` for a version that is not this tenant\u2019s, and writes NOTHING on the way out', async () => {
    const fake = makePrisma();
    spyOf(fake, 'financialConfigurationVersion', 'findFirst', true).mockResolvedValue(null);

    const written = await repositoryOver(fake).replacePayload(
      OTHER_TENANT,
      VERSION_ID,
      payloadWrite(),
      null,
      OUTBOX
    );

    expect(written).toBeNull();
    expect(spyOf(fake, 'financialDimensionLevel', 'deleteMany', true)).not.toHaveBeenCalled();
    expect(
      spyOf(fake, 'financialDimensionConfiguration', 'updateMany', true)
    ).not.toHaveBeenCalled();
    expect(spyOf(fake, 'financialDimensionLevel', 'create', true)).not.toHaveBeenCalled();
  });

  it('answers `null` when the version carries no payload row — there is no ladder here to replace', async () => {
    const fake = makePrisma();
    spyOf(fake, 'financialConfigurationVersion', 'findFirst', true).mockResolvedValue({
      ...versionRow(),
      dimensionPayloads: [],
    });

    const written = await repositoryOver(fake).replacePayload(
      TENANT,
      VERSION_ID,
      payloadWrite(),
      null,
      OUTBOX
    );

    expect(written).toBeNull();
    expect(
      spyOf(fake, 'financialDimensionConfiguration', 'updateMany', true)
    ).not.toHaveBeenCalled();
  });

  it('refuses a STALE write with the typed 409, quoting BOTH stamps, and deletes nothing', async () => {
    const fake = makePrisma();
    stubReplace(fake, { updatedAt: NOW });

    await expect(
      repositoryOver(fake).replacePayload(TENANT, VERSION_ID, payloadWrite(), LATER, OUTBOX)
    ).rejects.toMatchObject({
      response: {
        code: FINANCIAL_SETTINGS_ERROR.VERSION_CONFLICT,
        statusCode: 409,
        expectedUpdatedAt: LATER.toISOString(),
        actualUpdatedAt: NOW.toISOString(),
      },
    });
    expect(spyOf(fake, 'financialDimensionLevel', 'deleteMany', true)).not.toHaveBeenCalled();
  });

  it('accepts a stamp that EQUALS the stored one, to the millisecond', async () => {
    const fake = makePrisma();
    stubReplace(fake, { updatedAt: NOW });

    await repositoryOver(fake).replacePayload(TENANT, VERSION_ID, payloadWrite(), NOW, OUTBOX);

    expect(spyOf(fake, 'financialDimensionLevel', 'deleteMany', true)).toHaveBeenCalledTimes(1);
  });

  it('runs NO compare-and-set when the caller presents no stamp — last-writer-wins, knowingly', async () => {
    const fake = makePrisma();
    stubReplace(fake, { updatedAt: LATER });

    await repositoryOver(fake).replacePayload(TENANT, VERSION_ID, payloadWrite(), null, OUTBOX);

    expect(spyOf(fake, 'financialDimensionLevel', 'deleteMany', true)).toHaveBeenCalledTimes(1);
  });

  it('replaces in ONE transaction: audit first, then the GUARD, the delete, the payload write and the re-insert', async () => {
    const fake = makePrisma();
    stubReplace(fake, { updatedAt: NOW });

    await repositoryOver(fake).replacePayload(TENANT, VERSION_ID, payloadWrite(), NOW, OUTBOX);

    const order = touched(fake).filter((name) => name !== '$transaction.run');
    expect(order[0]).toBe('auditOutbox.create');
    // THE LOCK COMES BEFORE EVERY OTHER MUTATION, and the conditional write follows it: nothing is deleted,
    // re-inserted or half-replaced until the version row is locked and its status has been read under that lock.
    expect(order.indexOf('$queryRaw.lock')).toBeLessThan(
      order.indexOf('financialDimensionConfiguration.updateMany')
    );
    expect(order.indexOf('financialDimensionConfiguration.updateMany')).toBeLessThan(
      order.indexOf('financialDimensionLevel.deleteMany')
    );
    expect(order.indexOf('financialDimensionLevel.deleteMany')).toBeLessThan(
      order.indexOf('financialDimensionLevel.create')
    );
    for (const call of withoutTransactionMarker(fake)) expect(call.onTransaction).toBe(true);
  });

  it('deletes ONLY this tenant\u2019s rungs of THIS configuration, so a replace cannot touch a sibling version', async () => {
    const fake = makePrisma();
    stubReplace(fake, { updatedAt: NOW });

    await repositoryOver(fake).replacePayload(TENANT, VERSION_ID, payloadWrite(), NOW, OUTBOX);

    expect(spyOf(fake, 'financialDimensionLevel', 'deleteMany', true)).toHaveBeenCalledWith({
      where: { tenantId: TENANT, dimensionConfigurationId: CONFIG_ID },
    });
  });

  it('writes the payload with ONE conditional statement — tenant, version and `status = DRAFT` inside its predicate', async () => {
    const fake = makePrisma();
    stubReplace(fake, { updatedAt: NOW });

    await repositoryOver(fake).replacePayload(
      TENANT,
      VERSION_ID,
      payloadWrite({ levelCeiling: 4, notes: 'بازنگری' }),
      NOW,
      OUTBOX
    );

    // THE FIX, IN ONE ASSERTION. The row is addressed by its tenant AND its version — the compound unique that
    // bounds the write on both sides — and the version's STATUS is part of the same statement's predicate rather
    // than a read that happened earlier. A lifecycle transition that commits first is therefore not a window in
    // which a validated payload can still be replaced: it is a count of zero.
    expect(spyOf(fake, 'financialDimensionConfiguration', 'updateMany', true)).toHaveBeenCalledWith(
      {
        where: {
          tenantId: TENANT,
          versionId: VERSION_ID,
          version: { is: { status: 'DRAFT' } },
        },
        data: { levelCeiling: 4, notes: 'بازنگری' },
      }
    );
    // And it is the ONLY write that carries the payload: the unconditional `update` was the old, raceable shape.
    expect(spyOf(fake, 'financialDimensionConfiguration', 'update', true)).not.toHaveBeenCalled();
  });

  it('returns the replaced version loaded WHOLE, inside the same transaction', async () => {
    const fake = makePrisma();
    stubReplace(fake, { updatedAt: NOW });

    const written = await repositoryOver(fake).replacePayload(
      TENANT,
      VERSION_ID,
      payloadWrite(),
      NOW,
      OUTBOX
    );

    expect(written?.result.payload.id).toBe(CONFIG_ID);
    expect(spyOf(fake, 'financialConfigurationVersion', 'findFirst')).not.toHaveBeenCalled();
  });

  it('writes no audit row when the caller has nothing to record', async () => {
    const fake = makePrisma();
    stubReplace(fake, { updatedAt: NOW });

    await repositoryOver(fake).replacePayload(TENANT, VERSION_ID, payloadWrite(), NOW);

    expect(spyOf(fake, 'auditOutbox', 'create', true)).not.toHaveBeenCalled();
  });

  /* ------------------------------------------------------------------------------------------------
   * F-S5-2a — the DRAFT guard: what a zero count means, and what a refusal leaves behind
   * ---------------------------------------------------------------------------------------------- */

  it('REFUSES the write with the typed 409 when the LOCKED version is no longer a DRAFT, and touches no ladder', async () => {
    const fake = makePrisma();
    // The first read CANNOT see it: the transition has not committed when the transaction starts. THE LOCK is
    // what reports it — and because READ COMMITTED re-reads the row after waiting, the status it returns is the
    // committed one, which is exactly the status quoted in the refusal.
    spyOf(fake, 'financialConfigurationVersion', 'findFirst', true).mockResolvedValue({
      ...versionRow(),
      dimensionPayloads: [{ ...payloadRow(), levels: [levelRow()] }],
    });
    fake.queryRaw.mockResolvedValue([{ id: VERSION_ID, status: 'VALIDATED' }]);

    await expect(
      repositoryOver(fake).replacePayload(TENANT, VERSION_ID, payloadWrite(), null, OUTBOX)
    ).rejects.toMatchObject({
      response: {
        statusCode: 409,
        code: FINANCIAL_SETTINGS_ERROR.NOT_EDITABLE,
        status: 'VALIDATED',
      },
    });

    expect(fake.queryRaw).toHaveBeenCalledTimes(1);
    expect(
      spyOf(fake, 'financialDimensionConfiguration', 'updateMany', true)
    ).not.toHaveBeenCalled();
    expect(spyOf(fake, 'financialDimensionLevel', 'deleteMany', true)).not.toHaveBeenCalled();
    expect(spyOf(fake, 'financialDimensionLevel', 'create', true)).not.toHaveBeenCalled();
    expect(spyOf(fake, 'financialDimensionConfiguration', 'update', true)).not.toHaveBeenCalled();
    // THE AUDIT ROW IS WRITTEN FIRST AND THE REFUSAL THROWS, so it belongs to the transaction the rejection
    // rolls back — the property a returned `null` could not have had. The ORDER is what this fake can prove; the
    // rollback itself is PostgreSQL's, and `financial-dimension-draft-guard.e2e-spec.ts` measures it there.
    expect(touched(fake)[0]).toBe('$transaction.run');
    expect(touched(fake)[1]).toBe('auditOutbox.create');
  });

  it('answers the SAME 409 for every status that is not DRAFT, quoting the status rather than guessing it', async () => {
    for (const status of ['VALIDATED', 'PUBLISHED', 'ARCHIVED']) {
      const fake = makePrisma();
      spyOf(fake, 'financialConfigurationVersion', 'findFirst', true).mockResolvedValue({
        ...versionRow(),
        dimensionPayloads: [{ ...payloadRow(), levels: [levelRow()] }],
      });
      fake.queryRaw.mockResolvedValue([{ id: VERSION_ID, status }]);

      await expect(
        repositoryOver(fake).replacePayload(TENANT, VERSION_ID, payloadWrite(), null)
      ).rejects.toMatchObject({
        response: { statusCode: 409, code: FINANCIAL_SETTINGS_ERROR.NOT_EDITABLE, status },
      });

      expect(spyOf(fake, 'financialDimensionLevel', 'deleteMany', true)).not.toHaveBeenCalled();
    }
  });

  it('answers `null` when the LOCK finds no row — never a 409 for a version that is not there', async () => {
    const fake = makePrisma();
    spyOf(fake, 'financialConfigurationVersion', 'findFirst', true).mockResolvedValue({
      ...versionRow(),
      dimensionPayloads: [{ ...payloadRow(), levels: [levelRow()] }],
    });
    fake.queryRaw.mockResolvedValue([]);

    const written = await repositoryOver(fake).replacePayload(
      TENANT,
      VERSION_ID,
      payloadWrite(),
      null
    );

    expect(written).toBeNull();
    expect(
      spyOf(fake, 'financialDimensionConfiguration', 'updateMany', true)
    ).not.toHaveBeenCalled();
  });

  it('answers `null` when the payload row cannot be updated although the version IS a DRAFT — the missing-payload case', async () => {
    const fake = makePrisma();
    spyOf(fake, 'financialConfigurationVersion', 'findFirst', true).mockResolvedValue({
      ...versionRow(),
      dimensionPayloads: [{ ...payloadRow(), levels: [levelRow()] }],
    });
    spyOf(fake, 'financialDimensionConfiguration', 'updateMany', true).mockResolvedValue({
      count: 0,
    });

    const written = await repositoryOver(fake).replacePayload(
      TENANT,
      VERSION_ID,
      payloadWrite(),
      null,
      OUTBOX
    );

    // The lock answered DRAFT (the default), so the only remaining cause of a zero count is a payload row that is
    // not there — and the answer for that has always been `null`, not a refusal.
    expect(fake.queryRaw).toHaveBeenCalledTimes(1);
    expect(written).toBeNull();
    expect(spyOf(fake, 'financialDimensionLevel', 'deleteMany', true)).not.toHaveBeenCalled();
  });

  it('lets a write through while the version IS a DRAFT — the guard is a predicate, not a prohibition', async () => {
    const fake = makePrisma();
    stubReplace(fake, { updatedAt: NOW, status: 'DRAFT' });

    const written = await repositoryOver(fake).replacePayload(
      TENANT,
      VERSION_ID,
      payloadWrite(),
      NOW,
      OUTBOX
    );

    expect(
      spyOf(fake, 'financialDimensionConfiguration', 'updateMany', true)
    ).toHaveBeenCalledTimes(1);
    expect(spyOf(fake, 'financialDimensionLevel', 'deleteMany', true)).toHaveBeenCalledTimes(1);
    expect(written?.result.version.id).toBe(VERSION_ID);
  });
});

/* ------------------------------------------------------------------------------------------------
 * The certification projections — the dimension half of §4.7's re-pin rule
 * ---------------------------------------------------------------------------------------------- */

describe('FinancialDimensionRepository — loadLevelIdentityIds', () => {
  it('reads the identities a version DEFINES, tenant-scoped, in ordinal order and without duplicates', async () => {
    const fake = makePrisma();
    spyOf(fake, 'financialDimensionLevel', 'findMany').mockResolvedValue([
      { levelIdentityId: IDENTITY_1 },
      { levelIdentityId: IDENTITY_1 },
      { levelIdentityId: IDENTITY_2 },
    ]);

    const ids = await repositoryOver(fake).loadLevelIdentityIds(TENANT, VERSION_ID);

    expect(ids).toEqual([IDENTITY_1, IDENTITY_2]);
    expect(spyOf(fake, 'financialDimensionLevel', 'findMany')).toHaveBeenCalledWith({
      where: { tenantId: TENANT, versionId: VERSION_ID },
      select: { levelIdentityId: true },
      orderBy: { ordinal: 'asc' },
    });
  });

  it('answers an EMPTY list for a version whose ladder nobody wrote — a measurement, not a placeholder', async () => {
    const fake = makePrisma();
    spyOf(fake, 'financialDimensionLevel', 'findMany').mockResolvedValue([]);

    await expect(repositoryOver(fake).loadLevelIdentityIds(TENANT, VERSION_ID)).resolves.toEqual(
      []
    );
  });

  it('reads through the CALLER\u2019S transaction client when certification supplies one', async () => {
    const fake = makePrisma();
    spyOf(fake, 'financialDimensionLevel', 'findMany', true).mockResolvedValue([
      { levelIdentityId: IDENTITY_2 },
    ]);

    const ids = await repositoryOver(fake).loadLevelIdentityIds(
      TENANT,
      VERSION_ID,
      fake.tx as never
    );

    expect(ids).toEqual([IDENTITY_2]);
    expect(spyOf(fake, 'financialDimensionLevel', 'findMany')).not.toHaveBeenCalled();
  });
});

describe('FinancialDimensionRepository — loadValuesForIdentities', () => {
  it('asks the database NOTHING when the version defines no identities', async () => {
    const fake = makePrisma();

    await expect(repositoryOver(fake).loadValuesForIdentities(TENANT, [])).resolves.toEqual([]);
    expect(spyOf(fake, 'financialDimensionValue', 'findMany')).not.toHaveBeenCalled();
  });

  it('maps stored values onto the domain\u2019s projection, tenant-scoped by the identities it was given', async () => {
    const fake = makePrisma();
    spyOf(fake, 'financialDimensionValue', 'findMany').mockResolvedValue([
      {
        id: LEVEL_1,
        tenantId: TENANT,
        levelIdentityId: IDENTITY_1,
        code: '100',
        title: 'ستاد',
        parentValueId: null,
        isActive: true,
      },
    ]);

    const values = await repositoryOver(fake).loadValuesForIdentities(TENANT, [IDENTITY_1]);

    expect(values).toEqual([
      {
        id: LEVEL_1,
        levelIdentityId: IDENTITY_1,
        code: '100',
        title: 'ستاد',
        parentValueId: null,
        isActive: true,
      },
    ]);
    expect(spyOf(fake, 'financialDimensionValue', 'findMany')).toHaveBeenCalledWith({
      where: { tenantId: TENANT, levelIdentityId: { in: [IDENTITY_1] } },
      orderBy: [{ levelIdentityId: 'asc' }, { code: 'asc' }],
    });
  });
});

describe('FinancialDimensionRepository — loadPublishedChartReferences', () => {
  it('reads ONLY the references of PUBLISHED charts pinned to THIS version, tenant-scoped', async () => {
    const fake = makePrisma();
    spyOf(fake, 'financialAccountDimensionRule', 'findMany').mockResolvedValue([
      { dimensionLevel: { levelIdentityId: IDENTITY_1 }, requirement: 'REQUIRED' },
      { dimensionLevel: { levelIdentityId: IDENTITY_2 }, requirement: 'OPTIONAL' },
    ]);

    const references = await repositoryOver(fake).loadPublishedChartReferences(TENANT, VERSION_ID);

    expect(references).toEqual([
      { levelIdentityId: IDENTITY_1, requirement: 'REQUIRED' },
      { levelIdentityId: IDENTITY_2, requirement: 'OPTIONAL' },
    ]);
    expect(spyOf(fake, 'financialAccountDimensionRule', 'findMany')).toHaveBeenCalledWith({
      where: {
        tenantId: TENANT,
        dimensionVersionId: VERSION_ID,
        chartConfiguration: { version: { status: 'PUBLISHED' } },
      },
      select: { dimensionLevel: { select: { levelIdentityId: true } }, requirement: true },
    });
  });

  it('answers an empty list when no published chart depends on the version, rather than a fabricated one', async () => {
    const fake = makePrisma();
    spyOf(fake, 'financialAccountDimensionRule', 'findMany').mockResolvedValue([]);

    await expect(
      repositoryOver(fake).loadPublishedChartReferences(TENANT, VERSION_ID)
    ).resolves.toEqual([]);
  });
});

describe('FinancialDimensionRepository — toLevelInput', () => {
  it('projects a stored row onto the domain\u2019s level shape — the ONE place that knows column names', () => {
    expect(
      toLevelInput(levelRow({ parentLevelId: LEVEL_2, selfHierarchical: false, isActive: false }))
    ).toEqual({
      id: LEVEL_1,
      levelIdentityId: IDENTITY_1,
      ordinal: 1,
      code: '1',
      title: 'مرکز هزینه',
      valueKind: 'COST_CENTER',
      parentLevelId: LEVEL_2,
      selfHierarchical: false,
      isActive: false,
    });
  });

  it('keeps a deactivated rung deactivated — a level is never silently reactivated by reading it', () => {
    expect(toLevelInput(levelRow({ isActive: false })).isActive).toBe(false);
  });
});
