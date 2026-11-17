import { readFileSync } from 'fs';
import { join } from 'path';
import type { FinancialConfigurationVersion } from '../../../generated/financial-client';
import { FINANCIAL_SETTINGS_ERROR } from '../settings/settings';
import { FINANCIAL_CHART_ERROR, FINANCIAL_CHART_SCOPE } from './chart';
import { FinancialChartRepository } from './chart.repository';
import type { FinancialChartRecord } from './chart.repository';

/**
 * FS-2A / C2 — THE CHART REPOSITORY: the SQL's CONTRACT, proved against a hand-written fake client.
 *
 * WHAT THIS FILE CAN AND CANNOT PROVE
 * -----------------------------------
 * It proves the things a reviewer has to be able to read off the code without a database: that EVERY
 * query and EVERY write carries the tenant, that every write runs inside `$transaction`, that the audit
 * row is written FIRST inside it, that the clone uses `createMany` with the identity carried over and
 * MINTS NOTHING, that a compare-and-set distinguishes «stale» from «not yours», and that a constraint
 * violation becomes the typed code the plan names — while an unattributable one is rethrown rather than
 * relabelled.
 *
 * IT CANNOT PROVE THE DATABASE. That the open-draft index really fires, that the composite keys really
 * refuse a foreign parent, that a rolled-back clone leaves no audit row and no identity behind, and that
 * the self-referencing `createMany` is accepted at all are facts of PostgreSQL — and they are measured in
 * `docs/reports/FS-2A-C2-LAB/` against a DISPOSABLE instance, not asserted here. A fake client that
 * "confirms" a constraint would be a mock agreeing with itself.
 *
 * THE FAKE IS DELIBERATELY THIN: one recording spy per method, and a `$transaction` that runs the callback
 * with a SECOND client whose calls are marked as transactional. Nothing in the repository is stubbed out;
 * it runs for real against these objects.
 */

interface RecordedCall {
  model: string;
  method: string;
  args: Record<string, unknown>;
  onTransaction: boolean;
}

const MODELS = [
  'financialConfigurationVersion',
  'financialChartOfAccountsConfiguration',
  'financialAccountTier',
  'financialAccount',
  'financialAccountIdentity',
  // FS-2B — the table whose existence replaced FS-2A's constant. `resolveDimensionVersion` reads it.
  'financialDimensionConfiguration',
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

/**
 * F-002 — THE ROW LOCK'S `$queryRaw`, recorded like every other call.
 *
 * It is not a model delegate, so it does not belong in `MODELS`; it lives under this pseudo-model so that
 * `spyOf(fake, RAW_MODEL, 'queryRaw', true)` configures it and `touched(fake)` reports WHERE it happened —
 * the ordering fact («the lock precedes the mutation») that this suite exists to prove.
 *
 * THE DEFAULT IS A `DRAFT` ROW, because that is what every mutation path expects to find and what a test
 * that is not about the guard should get without saying so. A test that wants the two REFUSALS stubs `[]`
 * (no row of this tenant, this scope, this id) or a non-`DRAFT` status.
 */
const RAW_MODEL = '$queryRaw';
const DRAFT_HELD_ROW = [{ id: 'held-version', status: 'DRAFT' }];

type FakeClient = Record<string, Record<string, jest.Mock>>;

/**
 * A client whose delegates are jest spies, PLUS a recording VIEW of the same object — and the difference
 * between the two is the whole trick.
 *
 * The repository is given the VIEW: every call it makes is appended to the ordered log and then forwarded
 * to the jest spy, which is what the tests stub (`mockResolvedValue`) and assert on (`mock.calls`). If the
 * repository were given the spies directly, stubbing one would REPLACE the recording implementation and
 * the ORDER — the one thing this suite needs to prove about the audit row — would silently stop being
 * recorded for every method a test configured.
 *
 * TWO CLIENTS ARE BUILT FROM THE SAME SHAPE — the root client and the transaction client — and each view
 * marks which one it is, which is how "the outbox row is written on the TRANSACTION client" is asserted.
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
  spies[RAW_MODEL] = { queryRaw: jest.fn(() => Promise.resolve(DRAFT_HELD_ROW)) };

  const view = new Proxy(spies, {
    get(target: FakeClient, model: string) {
      // The lock is a tagged template, so its recorder must forward every interpolation rather than one
      // `args` object — and the SQL text is what a test reads to assert the predicate the lock carries.
      if (model === RAW_MODEL) {
        const raw = target[RAW_MODEL];
        if (raw === undefined) return undefined;
        // `$queryRaw` IS the callable — a tagged template, not a delegate with methods on it — so the recorder
        // is the function itself, and it forwards every interpolation rather than one `args` object.
        return (strings: TemplateStringsArray, ...values: unknown[]) => {
          calls.push({
            model: RAW_MODEL,
            method: 'queryRaw',
            args: { sql: Array.isArray(strings) ? strings.join(' $? ') : String(strings), values },
            onTransaction,
          });
          return raw.queryRaw(strings, ...values);
        };
      }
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
}

function makePrisma(): FakePrisma {
  const calls: RecordedCall[] = [];
  const root = makeClient(calls, false);
  const transactional = makeClient(calls, true);
  const $transaction = jest.fn(async (run: (client: FakeClient) => Promise<unknown>) => {
    calls.push({ model: '$transaction', method: 'run', args: {}, onTransaction: false });
    return run(transactional.view);
  });
  (root.view as unknown as Record<string, unknown>).$transaction = $transaction;
  return { prisma: root.view, root: root.spies, tx: transactional.spies, calls, $transaction };
}

/** The spy for one model+method — the object a test configures and asserts on. */
function spyOf(fake: FakePrisma, model: string, method: string, onTransaction = false): jest.Mock {
  const client = onTransaction ? fake.tx : fake.root;
  return client[model][method];
}

/** The repository under test, given the fake client. */
function repositoryOver(fake: FakePrisma): FinancialChartRepository {
  return new FinancialChartRepository(fake.prisma as never);
}

/** The order in which models were touched, so "the audit row is FIRST" can be asserted. */
function touched(fake: FakePrisma): string[] {
  return fake.calls.map((call) => `${call.model}.${call.method}`);
}

/** The calls made INSIDE the transaction, without the marker that records the transaction itself. */
function withinTransaction(fake: FakePrisma): RecordedCall[] {
  return fake.calls.filter((call) => call.model !== '$transaction');
}

/**
 * The SQL the transaction's LOCK issued — so «the lock's predicate names the tenant, the id and the scope»
 * is an assertion about the statement that was sent, not about a comment claiming it. Whitespace is collapsed
 * because the template's own indentation is not part of the predicate.
 */
function lockedSql(fake: FakePrisma): string {
  const lock = fake.calls.find((call) => call.model === RAW_MODEL);
  return lock === undefined ? '' : String(lock.args.sql).replace(/\s+/g, ' ');
}

/** The values the lock was BOUND with, in order — the three the predicate cannot be true without. */
function lockedValues(fake: FakePrisma): unknown[] {
  const lock = fake.calls.find((call) => call.model === RAW_MODEL);
  return lock === undefined ? [] : (lock.args.values as unknown[]);
}

/* ------------------------------------------------------------------------------------------------
 * Fixtures
 * ---------------------------------------------------------------------------------------------- */

const TENANT = 'tenant-a';
const VERSION_ID = 'aaaaaaaa-0000-4000-8000-000000000001';
const CONFIG_ID = 'bbbbbbbb-0000-4000-8000-000000000001';
const TIER2 = 'cccccccc-1111-4000-8000-000000000001';
const ROOT_ROW = 'eeeeeeee-0000-4000-8000-000000000001';
const CHILD_ROW = 'eeeeeeee-1111-4000-8000-000000000001';
const ROOT = 'dddddddd-0000-4000-8000-000000000001';
const CHILD = 'dddddddd-1111-4000-8000-000000000001';
const NOW = new Date('2026-11-11T08:00:00.000Z');
const OUTBOX = { tenantId: TENANT, auditId: 'audit-1', payload: { action: 'chart.create' } };

function versionRow(
  overrides: Partial<FinancialConfigurationVersion> = {}
): FinancialConfigurationVersion {
  return {
    // ADR-0007 `§P§17-A` — THE BOOK AXIS, stated as the TENANT's own version (`null` pair, which IS the
    // tenant's row and not "unknown"). A fixture that omits these three columns no longer compiles: the
    // generated client states them as `string | null`, so the omission is a type error rather than a row
    // that silently reads as tenant-level.
    bookLegalEntityId: null,
    bookFramework: null,
    returnToTenantFrom: null,

    id: VERSION_ID,
    tenantId: TENANT,
    scope: FINANCIAL_CHART_SCOPE,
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

/** A chart version loaded whole, as `loadChart` returns it. */
function chartRecord(overrides: Partial<Record<string, unknown>> = {}): FinancialChartRecord {
  return {
    version: versionRow(),
    payload: {
      id: CONFIG_ID,
      tenantId: TENANT,
      versionId: VERSION_ID,
      versionScope: FINANCIAL_CHART_SCOPE,
      title: 'کدینگ',
      description: null,
      tierCount: 2,
      separator: '.',
      dimensionVersionId: null,
      dimensionScope: 'ANALYTICAL_DIMENSIONS',
      notes: null,
      createdAt: NOW,
      updatedAt: NOW,
    },
    tiers: [
      {
        id: 'cccccccc-0000-4000-8000-000000000001',
        tenantId: TENANT,
        chartConfigurationId: CONFIG_ID,
        ordinal: 1,
        code: '1',
        title: 'گروه',
        codeLength: 1,
        isPostingCapable: false,
        createdAt: NOW,
        updatedAt: NOW,
      },
      {
        id: TIER2,
        tenantId: TENANT,
        chartConfigurationId: CONFIG_ID,
        ordinal: 2,
        code: '11',
        title: 'کل',
        codeLength: 2,
        isPostingCapable: true,
        createdAt: NOW,
        updatedAt: NOW,
      },
    ],
    accounts: [
      {
        id: ROOT_ROW,
        tenantId: TENANT,
        chartConfigurationId: CONFIG_ID,
        tierId: 'cccccccc-0000-4000-8000-000000000001',
        accountIdentityId: ROOT,
        code: '1',
        title: 'دارایی',
        parentAccountId: null,
        nature: 'DEBIT',
        isPosting: false,
        isControl: false,
        isAggregate: true,
        isActive: true,
        codePath: '1.',
        notes: null,
        createdAt: NOW,
        updatedAt: NOW,
      },
      {
        id: CHILD_ROW,
        tenantId: TENANT,
        chartConfigurationId: CONFIG_ID,
        tierId: TIER2,
        accountIdentityId: CHILD,
        code: '11',
        title: 'موجودی نقد',
        parentAccountId: ROOT_ROW,
        nature: 'DEBIT',
        isPosting: true,
        isControl: false,
        isAggregate: false,
        isActive: true,
        codePath: '1.11.',
        notes: null,
        createdAt: NOW,
        updatedAt: NOW,
      },
    ],
    pin: null,
    ...overrides,
  } as FinancialChartRecord;
}

/**
 * What the fake answers when the repository loads or reloads the chart.
 *
 * THE SHAPE MATTERS: `loadChartTx` reads through ONE nested include, so the row it expects is the version
 * with a `chartPayloads` list carrying the ladder, the accounts and the resolved pin — exactly what
 * Prisma would hand back. A fake that returned the columns alone would make every write report 'missing'.
 */
function reloaded(fake: FakePrisma, record: FinancialChartRecord = chartRecord()): void {
  const included = {
    ...record.version,
    chartPayloads: [
      {
        ...record.payload,
        tiers: record.tiers,
        accounts: record.accounts,
        pinnedDimensionVersion: record.pin,
      },
    ],
  };
  spyOf(fake, 'financialConfigurationVersion', 'findFirst', true).mockResolvedValue(included);
  spyOf(fake, 'financialConfigurationVersion', 'findFirst').mockResolvedValue(included);
}

describe('FS-2A / C2 — the chart repository', () => {
  describe('reads: tenant-scoped, and ONE query per shape', () => {
    it('loads a chart version WHOLE in one call, with the ladder, the accounts and the pin included', async () => {
      const fake = makePrisma();
      reloaded(fake);

      const record = await repositoryOver(fake).loadChart(TENANT, VERSION_ID);

      expect(spyOf(fake, 'financialConfigurationVersion', 'findFirst')).toHaveBeenCalledTimes(1);
      const args = spyOf(fake, 'financialConfigurationVersion', 'findFirst').mock.calls[0][0] as {
        where: Record<string, unknown>;
        include: Record<string, unknown>;
      };
      // The tenant is in the WHERE, and the scope too — a foreign id or a non-chart version is "missing".
      expect(args.where).toEqual({
        tenantId: TENANT,
        id: VERSION_ID,
        scope: FINANCIAL_CHART_SCOPE,
      });
      // NO N+1: the ladder, the accounts and the pin travel with the version row. The counts below are the
      // generated client's own include shape, so a dropped include fails here rather than in production.
      const chartPayloads = args.include.chartPayloads as { include: Record<string, unknown> };
      expect(Object.keys(chartPayloads.include).sort()).toEqual([
        'accounts',
        'pinnedDimensionVersion',
        'tiers',
      ]);
      expect(record?.accounts).toHaveLength(2);
      expect(record?.pin).toBeNull();
    });

    it('answers null for a foreign tenant, an absent id, and a version with no payload alike', async () => {
      const absent = makePrisma();
      spyOf(absent, 'financialConfigurationVersion', 'findFirst').mockResolvedValue(null);
      expect(await repositoryOver(absent).loadChart(TENANT, VERSION_ID)).toBeNull();

      const corrupt = makePrisma();
      spyOf(corrupt, 'financialConfigurationVersion', 'findFirst').mockResolvedValue({
        ...versionRow(),
        chartPayloads: [],
      });
      expect(await repositoryOver(corrupt).loadChart(TENANT, VERSION_ID)).toBeNull();
    });

    it('lists the tenant chart versions newest-first, counting accounts with `_count` rather than a query each', async () => {
      const fake = makePrisma();
      spyOf(fake, 'financialConfigurationVersion', 'findMany').mockResolvedValue([
        {
          ...versionRow({ versionNumber: 2 }),
          chartPayloads: [
            {
              ...chartRecord().payload,
              _count: { accounts: 2, tiers: 2 },
            },
          ],
        },
        { ...versionRow({ versionNumber: 1 }), chartPayloads: [] },
      ]);

      const rows = await repositoryOver(fake).listChartVersions(TENANT, { status: 'DRAFT' });

      expect(spyOf(fake, 'financialConfigurationVersion', 'findMany')).toHaveBeenCalledTimes(1);
      const args = spyOf(fake, 'financialConfigurationVersion', 'findMany').mock.calls[0][0] as {
        where: Record<string, unknown>;
        orderBy: Record<string, unknown>;
        include: { chartPayloads: { select: Record<string, unknown> } };
      };
      expect(args.where).toEqual({
        tenantId: TENANT,
        scope: FINANCIAL_CHART_SCOPE,
        status: 'DRAFT',
      });
      expect(args.orderBy).toEqual({ versionNumber: 'desc' });
      expect(args.include.chartPayloads.select._count).toEqual({
        select: { accounts: true, tiers: true },
      });
      expect(rows.map((row) => row.accountCount)).toEqual([2, 0]);
      expect(rows[1].payload).toBeNull();
    });

    it('resolves a PIN tenant-scoped and WITHOUT filtering the scope, so the rule can refuse a wrong scope', async () => {
      const fake = makePrisma();
      spyOf(fake, 'financialConfigurationVersion', 'findFirst').mockResolvedValue({
        id: 'ffffffff-0000-4000-8000-000000000001',
        tenantId: TENANT,
        scope: 'FISCAL_CALENDAR',
        status: 'PUBLISHED',
      });
      // FS-2B / D6 — the measurement is a REAL lookup now, so the double states its answer instead of the
      // assertion resting on a model that does not exist. `null` is Prisma's "no row", and it is the answer
      // for a version of another scope. The POSITIVE half — that a payload row reports `true` — is the test
      // below; neither is weakened to keep the old sentence green.
      spyOf(fake, 'financialDimensionConfiguration', 'findFirst').mockResolvedValue(null);

      const pin = await repositoryOver(fake).resolveDimensionVersion(
        TENANT,
        'ffffffff-0000-4000-8000-000000000001'
      );

      const args = spyOf(fake, 'financialConfigurationVersion', 'findFirst').mock.calls[0][0] as {
        where: Record<string, unknown>;
      };
      expect(args.where).toEqual({
        tenantId: TENANT,
        id: 'ffffffff-0000-4000-8000-000000000001',
      });
      expect(pin).toEqual({
        versionId: 'ffffffff-0000-4000-8000-000000000001',
        tenantId: TENANT,
        scope: 'FISCAL_CALENDAR',
        status: 'PUBLISHED',
        // The measurement, not a guess.
        hasDimensionPayload: false,
      });
    });

    it("MEASURES a pin's dimension payload with a real TENANT-scoped lookup on the version it names", async () => {
      const fake = makePrisma();
      const dimensionVersionId = 'ffffffff-0000-4000-8000-000000000001';
      spyOf(fake, 'financialConfigurationVersion', 'findFirst').mockResolvedValue({
        id: dimensionVersionId,
        tenantId: TENANT,
        scope: 'ANALYTICAL_DIMENSIONS',
        status: 'PUBLISHED',
      });
      spyOf(fake, 'financialDimensionConfiguration', 'findFirst').mockResolvedValue({
        id: 'eeeeeeee-0000-4000-8000-000000000001',
      });

      const pin = await repositoryOver(fake).resolveDimensionVersion(TENANT, dimensionVersionId);

      const args = spyOf(fake, 'financialDimensionConfiguration', 'findFirst').mock.calls[0][0] as {
        where: Record<string, unknown>;
        select: Record<string, unknown>;
      };
      // BOTH keys, and no scope filter: the tenant is the isolation boundary, the version is the row the pin
      // names, and the SCOPE is a fact the domain rule reads rather than a reason to hide the row (see the
      // method's own doc — a filtered query would report "no such version" where the real answer is "wrong scope").
      expect(args.where).toEqual({ tenantId: TENANT, versionId: dimensionVersionId });
      expect(args.select).toEqual({ id: true });
      expect(pin?.hasDimensionPayload).toBe(true);
    });
  });

  describe('createDraft: ONE transaction, audit row FIRST', () => {
    it('writes MAX+1 as a DRAFT with its payload, and touches NO tier, account or identity', async () => {
      const fake = makePrisma();
      reloaded(fake);
      spyOf(fake, 'financialConfigurationVersion', 'aggregate', true).mockResolvedValue({
        _max: { versionNumber: 4 },
      });
      spyOf(fake, 'financialConfigurationVersion', 'create', true).mockResolvedValue({
        id: VERSION_ID,
      });
      spyOf(fake, 'financialChartOfAccountsConfiguration', 'create', true).mockResolvedValue({
        id: CONFIG_ID,
      });

      const result = await repositoryOver(fake).createDraft(
        TENANT,
        'user-1',
        VERSION_ID,
        {
          title: 'کدینگ ۱۴۰۵',
          description: null,
          tierCount: 3,
          separator: '.',
          dimensionVersionId: null,
          notes: null,
        },
        null,
        OUTBOX
      );

      // THE AUDIT ROW IS FIRST, AND ON THE TRANSACTION CLIENT: a failure after it rolls it back, which is
      // the property the DB lab then forces for real.
      expect(withinTransaction(fake)[0]).toMatchObject({
        model: 'auditOutbox',
        method: 'create',
        onTransaction: true,
      });
      expect(spyOf(fake, 'auditOutbox', 'create', true)).toHaveBeenCalledWith({ data: OUTBOX });

      const versionCreate = spyOf(fake, 'financialConfigurationVersion', 'create', true).mock
        .calls[0][0] as { data: Record<string, unknown> };
      expect(versionCreate.data).toMatchObject({
        id: VERSION_ID,
        tenantId: TENANT,
        scope: FINANCIAL_CHART_SCOPE,
        versionNumber: 5,
        status: 'DRAFT',
        createdByUserId: 'user-1',
      });
      // A fresh draft supersedes nothing.
      expect(versionCreate.data).not.toHaveProperty('supersededById');

      const payloadCreate = spyOf(fake, 'financialChartOfAccountsConfiguration', 'create', true)
        .mock.calls[0][0] as { data: Record<string, unknown> };
      expect(payloadCreate.data).toMatchObject({
        tenantId: TENANT,
        versionId: VERSION_ID,
        title: 'کدینگ ۱۴۰۵',
        tierCount: 3,
        separator: '.',
        dimensionVersionId: null,
      });

      // A new chart is empty by construction: nothing else is written, and NO identity is minted.
      expect(spyOf(fake, 'financialAccountTier', 'createMany', true)).not.toHaveBeenCalled();
      expect(spyOf(fake, 'financialAccount', 'createMany', true)).not.toHaveBeenCalled();
      expect(spyOf(fake, 'financialAccountIdentity', 'create', true)).not.toHaveBeenCalled();
      expect(result.status).toBe('written');
    });

    it('CLONES: one createMany for the ladder, one for the accounts, the SAME identities, and ZERO mints', async () => {
      const fake = makePrisma();
      const source = chartRecord();
      spyOf(fake, 'financialConfigurationVersion', 'findFirst', true).mockResolvedValue({
        ...source.version,
        chartPayloads: [
          {
            ...source.payload,
            tiers: source.tiers,
            accounts: source.accounts,
            pinnedDimensionVersion: source.pin,
          },
        ],
      });
      spyOf(fake, 'financialConfigurationVersion', 'aggregate', true).mockResolvedValue({
        _max: { versionNumber: 1 },
      });
      spyOf(fake, 'financialConfigurationVersion', 'create', true).mockResolvedValue({
        id: VERSION_ID,
      });
      spyOf(fake, 'financialChartOfAccountsConfiguration', 'create', true).mockResolvedValue({
        id: CONFIG_ID,
      });
      // The post-write identity check re-reads what the clone actually holds.
      spyOf(fake, 'financialAccount', 'findMany', true).mockResolvedValue([
        { accountIdentityId: ROOT },
        { accountIdentityId: CHILD },
      ]);

      await repositoryOver(fake).createDraft(
        TENANT,
        'user-1',
        VERSION_ID,
        {
          title: 'کدینگ ۱۴۰۵',
          description: null,
          tierCount: 2,
          separator: '.',
          dimensionVersionId: null,
          notes: null,
        },
        { sourceVersionId: VERSION_ID, codePathByStableId: { [ROOT]: '1.', [CHILD]: '1.11.' } },
        OUTBOX
      );

      const versionCreate = spyOf(fake, 'financialConfigurationVersion', 'create', true).mock
        .calls[0][0] as { data: Record<string, unknown> };
      // §4.7 step 3: the successor NAMES the version it replaces.
      expect(versionCreate.data.supersededById).toBe(VERSION_ID);

      // ONE statement for the whole ladder, NOT one per rung.
      expect(spyOf(fake, 'financialAccountTier', 'createMany', true)).toHaveBeenCalledTimes(1);
      const tierData = (
        spyOf(fake, 'financialAccountTier', 'createMany', true).mock.calls[0][0] as {
          data: { id: string; ordinal: number; code: string; codeLength: number }[];
        }
      ).data;
      expect(tierData.map((tier) => [tier.ordinal, tier.code, tier.codeLength])).toEqual([
        [1, '1', 1],
        [2, '11', 2],
      ]);
      // NEW row ids: a clone writes new rows and never the source's.
      expect(tierData.map((tier) => tier.id)).not.toContain(TIER2);

      // §4.7 step 5: ONE createMany, identities VERBATIM, parents re-pointed at the new rows.
      expect(spyOf(fake, 'financialAccount', 'createMany', true)).toHaveBeenCalledTimes(1);
      const accountData = (
        spyOf(fake, 'financialAccount', 'createMany', true).mock.calls[0][0] as {
          data: {
            id: string;
            accountIdentityId: string;
            parentAccountId: string | null;
            codePath: string;
            chartConfigurationId: string;
          }[];
        }
      ).data;
      expect(accountData.map((row) => row.accountIdentityId)).toEqual([ROOT, CHILD]);
      expect(accountData.every((row) => row.chartConfigurationId === CONFIG_ID)).toBe(true);
      const newRoot = accountData.find((row) => row.accountIdentityId === ROOT);
      const newChild = accountData.find((row) => row.accountIdentityId === CHILD);
      expect(newChild?.parentAccountId).toBe(newRoot?.id);
      expect(accountData.map((row) => row.codePath)).toEqual(['1.', '1.11.']);

      // §4.3 row 12 and §4.7 step 5: NOT ONE IDENTITY IS MINTED, and the audit row still opened the act.
      expect(spyOf(fake, 'financialAccountIdentity', 'create', true)).not.toHaveBeenCalled();
      expect(spyOf(fake, 'auditOutbox', 'create', true)).toHaveBeenCalledWith({ data: OUTBOX });
    });
  });

  describe('replacePayload: the compare-and-set, in one transaction', () => {
    it('claims the version row on `updatedAt` FIRST, then writes the payload — both tenant-scoped', async () => {
      const fake = makePrisma();
      spyOf(fake, 'financialConfigurationVersion', 'updateMany', true).mockResolvedValue({
        count: 1,
      });
      spyOf(fake, 'financialChartOfAccountsConfiguration', 'updateMany', true).mockResolvedValue({
        count: 1,
      });
      reloaded(fake);

      const result = await repositoryOver(fake).replacePayload(
        TENANT,
        VERSION_ID,
        NOW,
        {
          title: 'کدینگ ۱۴۰۵',
          description: null,
          tierCount: 2,
          separator: '-',
          dimensionVersionId: null,
          notes: 'یادداشت',
        },
        OUTBOX
      );

      // THE ORDER: the audit row, the LOCK, the CLAIM, the payload, then the reload — one transaction, one act.
      // F-002 put the lock here: after the audit row (so a rollback is still falsifiable) and before the
      // first statement that can change anything.
      expect(touched(fake)).toEqual([
        '$transaction.run',
        'auditOutbox.create',
        '$queryRaw.queryRaw',
        'financialConfigurationVersion.updateMany',
        'financialChartOfAccountsConfiguration.updateMany',
        'financialConfigurationVersion.findFirst',
      ]);
      expect(lockedSql(fake)).toContain('FOR UPDATE');
      const claim = spyOf(fake, 'financialConfigurationVersion', 'updateMany', true).mock
        .calls[0][0] as { where: Record<string, unknown>; data: Record<string, unknown> };
      expect(claim.where).toEqual({
        tenantId: TENANT,
        id: VERSION_ID,
        scope: FINANCIAL_CHART_SCOPE,
        status: 'DRAFT',
        updatedAt: NOW,
      });
      // THE STAMP IS WRITTEN EXPLICITLY: the CAS compares this column, so the write that changes the row is
      // the write that stamps it — never `@updatedAt` doing it invisibly.
      expect(claim.data.updatedAt).toBeInstanceOf(Date);
      const payloadWrite = spyOf(fake, 'financialChartOfAccountsConfiguration', 'updateMany', true)
        .mock.calls[0][0] as { where: Record<string, unknown>; data: Record<string, unknown> };
      expect(payloadWrite.where).toEqual({
        tenantId: TENANT,
        versionId: VERSION_ID,
        version: { is: { status: 'DRAFT' } },
      });
      expect(payloadWrite.data).toMatchObject({ separator: '-', notes: 'یادداشت' });
      expect(result.status).toBe('written');
    });

    it('answers CONFLICT for a stale stamp and MISSING for a version that is not this tenant — two different facts', async () => {
      const stale = makePrisma();
      spyOf(stale, 'financialConfigurationVersion', 'updateMany', true).mockResolvedValue({
        count: 0,
      });
      spyOf(stale, 'financialConfigurationVersion', 'findFirst', true).mockResolvedValue({
        id: VERSION_ID,
      });
      const staleResult = await repositoryOver(stale).replacePayload(
        TENANT,
        VERSION_ID,
        NOW,
        {
          title: 'x',
          description: null,
          tierCount: 2,
          separator: '.',
          dimensionVersionId: null,
          notes: null,
        },
        OUTBOX
      );
      expect(staleResult).toEqual({ status: 'conflict' });
      // Nothing else was written, and the payload was never touched.
      expect(
        spyOf(stale, 'financialChartOfAccountsConfiguration', 'updateMany', true)
      ).not.toHaveBeenCalled();

      const foreign = makePrisma();
      // F-002: the LOCK is what answers «not yours» now — there is no row of this tenant to hold, so the
      // claim and its existence probe are never reached at all.
      spyOf(foreign, RAW_MODEL, 'queryRaw', true).mockResolvedValue([]);
      spyOf(foreign, 'financialConfigurationVersion', 'updateMany', true).mockResolvedValue({
        count: 0,
      });
      spyOf(foreign, 'financialConfigurationVersion', 'findFirst', true).mockResolvedValue(null);
      const foreignResult = await repositoryOver(foreign).replacePayload(
        TENANT,
        VERSION_ID,
        NOW,
        {
          title: 'x',
          description: null,
          tierCount: 2,
          separator: '.',
          dimensionVersionId: null,
          notes: null,
        },
        OUTBOX
      );
      expect(foreignResult).toEqual({ status: 'missing' });
    });

    it('omits the stamp from the WHERE when the caller is not guarding — §4.4.1 says it is optional', async () => {
      const fake = makePrisma();
      spyOf(fake, 'financialConfigurationVersion', 'updateMany', true).mockResolvedValue({
        count: 1,
      });
      spyOf(fake, 'financialChartOfAccountsConfiguration', 'updateMany', true).mockResolvedValue({
        count: 1,
      });
      reloaded(fake);

      await repositoryOver(fake).replacePayload(
        TENANT,
        VERSION_ID,
        null,
        {
          title: 'x',
          description: null,
          tierCount: 2,
          separator: '.',
          dimensionVersionId: null,
          notes: null,
        },
        OUTBOX
      );

      const claim = spyOf(fake, 'financialConfigurationVersion', 'updateMany', true).mock
        .calls[0][0] as { where: Record<string, unknown> };
      expect(claim.where).not.toHaveProperty('updatedAt');
      expect(claim.where.tenantId).toBe(TENANT);
    });
  });

  describe('writeLadder: reconcile by ordinal, in one transaction', () => {
    it('deletes only the vanished rungs, upserts the rest by ordinal, and moves `tierCount` with the ladder', async () => {
      const fake = makePrisma();
      spyOf(fake, 'financialChartOfAccountsConfiguration', 'findFirst', true).mockResolvedValue({
        id: CONFIG_ID,
      });
      // `tierCount` is written by a conditional statement now, so its count is stubbed as the one row it is.
      spyOf(fake, 'financialChartOfAccountsConfiguration', 'updateMany', true).mockResolvedValue({
        count: 1,
      });
      spyOf(fake, 'financialAccountTier', 'findMany', true).mockResolvedValue([
        { ordinal: 3 },
        { ordinal: 2 },
        { ordinal: 1 },
      ]);
      reloaded(fake);

      const result = await repositoryOver(fake).writeLadder(
        TENANT,
        VERSION_ID,
        [
          { ordinal: 2, code: '11', title: 'کل', codeLength: 2, isPostingCapable: true },
          { ordinal: 1, code: '1', title: 'گروه', codeLength: 1, isPostingCapable: false },
        ],
        OUTBOX
      );

      expect(withinTransaction(fake)[0].model).toBe('auditOutbox');
      expect(spyOf(fake, 'financialAccountTier', 'deleteMany', true)).toHaveBeenCalledWith({
        where: { tenantId: TENANT, chartConfigurationId: CONFIG_ID, ordinal: { in: [3] } },
      });
      const upserts = spyOf(fake, 'financialAccountTier', 'upsert', true).mock.calls.map(
        (call) =>
          call[0] as {
            where: Record<string, unknown>;
            create: Record<string, unknown>;
            update: Record<string, unknown>;
          }
      );
      // The ladder is written in ORDINAL order, and every composite key carries the tenant.
      expect(upserts.map((call) => call.create.ordinal)).toEqual([1, 2]);
      expect(upserts[0].where.tenantId_chartConfigurationId_ordinal).toEqual({
        tenantId: TENANT,
        chartConfigurationId: CONFIG_ID,
        ordinal: 1,
      });
      expect(upserts[0].create.tenantId).toBe(TENANT);
      expect(upserts[0].update).toHaveProperty('updatedAt');
      // `tierCount` FOLLOWS THE LADDER, in the same transaction.
      const payloadWrite = spyOf(fake, 'financialChartOfAccountsConfiguration', 'updateMany', true)
        .mock.calls[0][0] as { where: Record<string, unknown>; data: Record<string, unknown> };
      expect(payloadWrite.where).toEqual({
        tenantId: TENANT,
        versionId: VERSION_ID,
        version: { is: { status: 'DRAFT' } },
      });
      expect(payloadWrite.data.tierCount).toBe(2);
      expect(result.status).toBe('written');
    });

    it('answers MISSING when the version has no payload row of this tenant', async () => {
      const fake = makePrisma();
      spyOf(fake, 'financialChartOfAccountsConfiguration', 'findFirst', true).mockResolvedValue(
        null
      );

      const result = await repositoryOver(fake).writeLadder(
        TENANT,
        VERSION_ID,
        [{ ordinal: 1, code: '1', title: 'گروه', codeLength: 1, isPostingCapable: false }],
        OUTBOX
      );

      expect(result).toEqual({ status: 'missing' });
      expect(spyOf(fake, 'financialAccountTier', 'upsert', true)).not.toHaveBeenCalled();
    });
  });

  describe('accounts: the mint, the patch and the flip', () => {
    it('creates the IDENTITY with the id the service minted, then the row — one act, tenant everywhere', async () => {
      const fake = makePrisma();
      spyOf(fake, 'financialChartOfAccountsConfiguration', 'findFirst', true).mockResolvedValue({
        id: CONFIG_ID,
      });
      spyOf(fake, 'financialAccountTier', 'findFirst', true).mockResolvedValue({ id: TIER2 });
      spyOf(fake, 'financialAccount', 'findFirst', true).mockResolvedValue({ id: ROOT_ROW });
      spyOf(fake, 'financialAccountIdentity', 'create', true).mockResolvedValue({ id: CHILD });
      reloaded(fake);

      const result = await repositoryOver(fake).createAccount(
        TENANT,
        VERSION_ID,
        'user-1',
        {
          accountId: CHILD_ROW,
          stableId: CHILD,
          tierOrdinal: 2,
          parentStableId: ROOT,
          code: '11',
          title: 'موجودی نقد',
          codePath: '1.11.',
          nature: 'DEBIT',
          isPosting: true,
          isControl: false,
          isAggregate: false,
          notes: null,
        },
        OUTBOX
      );

      // The audit row opens the transaction; the identity and the row follow it, in that order.
      expect(touched(fake).slice(0, 2)).toEqual(['$transaction.run', 'auditOutbox.create']);
      expect(spyOf(fake, 'financialAccountIdentity', 'create', true)).toHaveBeenCalledWith({
        data: { id: CHILD, tenantId: TENANT, createdByUserId: 'user-1' },
        select: { id: true },
      });
      const accountCreate = spyOf(fake, 'financialAccount', 'create', true).mock.calls[0][0] as {
        data: Record<string, unknown>;
      };
      expect(accountCreate.data).toEqual({
        id: CHILD_ROW,
        tenantId: TENANT,
        chartConfigurationId: CONFIG_ID,
        tierId: TIER2,
        accountIdentityId: CHILD,
        code: '11',
        title: 'موجودی نقد',
        parentAccountId: ROOT_ROW,
        nature: 'DEBIT',
        isPosting: true,
        isControl: false,
        isAggregate: false,
        codePath: '1.11.',
        notes: null,
      });
      expect(result.status).toBe('written');
    });

    it('PATCHES one account with tenant-first keys and rewrites the subtree by IDENTITY', async () => {
      const fake = makePrisma();
      spyOf(fake, 'financialChartOfAccountsConfiguration', 'findFirst', true).mockResolvedValue({
        id: CONFIG_ID,
      });
      spyOf(fake, 'financialAccount', 'findFirst', true).mockResolvedValue({ id: CHILD_ROW });
      // The patch is a conditional write now: one row matched, and its count is read.
      spyOf(fake, 'financialAccount', 'updateMany', true).mockResolvedValue({ count: 1 });
      reloaded(fake);

      const result = await repositoryOver(fake).updateAccount(
        TENANT,
        VERSION_ID,
        CHILD,
        { code: '12', codePath: '1.12.', descendantCodePaths: { [ROOT]: '1.' } },
        OUTBOX
      );

      const patch = spyOf(fake, 'financialAccount', 'updateMany', true).mock.calls[0][0] as {
        where: Record<string, unknown>;
        data: Record<string, unknown>;
      };
      expect(patch.where).toEqual({
        tenantId: TENANT,
        chartConfigurationId: CONFIG_ID,
        id: CHILD_ROW,
        chartConfiguration: { version: { is: { status: 'DRAFT' } } },
      });
      expect(patch.data).toMatchObject({ code: '12', codePath: '1.12.' });
      expect(patch.data.updatedAt).toBeInstanceOf(Date);
      // The subtree's paths are written BY IDENTITY, one scoped statement each — never a textual
      // `replace` over the whole table.
      const subtreeWrite = spyOf(fake, 'financialAccount', 'updateMany', true).mock.calls[1][0] as {
        where: Record<string, unknown>;
        data: Record<string, unknown>;
      };
      expect(subtreeWrite.where).toEqual({
        tenantId: TENANT,
        chartConfigurationId: CONFIG_ID,
        accountIdentityId: ROOT,
        chartConfiguration: { version: { is: { status: 'DRAFT' } } },
      });
      expect(subtreeWrite.data).toEqual({ codePath: '1.', updatedAt: expect.any(Date) });
      expect(result.status).toBe('written');
    });

    it('answers MISSING when the identity is not an account of this version', async () => {
      const fake = makePrisma();
      spyOf(fake, 'financialChartOfAccountsConfiguration', 'findFirst', true).mockResolvedValue({
        id: CONFIG_ID,
      });
      spyOf(fake, 'financialAccount', 'findFirst', true).mockResolvedValue(null);

      const result = await repositoryOver(fake).updateAccount(
        TENANT,
        VERSION_ID,
        'not-here',
        { title: 'x' },
        OUTBOX
      );

      expect(result).toEqual({ status: 'missing' });
      expect(spyOf(fake, 'financialAccount', 'updateMany', true)).not.toHaveBeenCalled();
    });

    it('FLIPS the flag with a tenant-first updateMany, answering MISSING when nothing matched', async () => {
      const flipped = makePrisma();
      spyOf(flipped, 'financialChartOfAccountsConfiguration', 'findFirst', true).mockResolvedValue({
        id: CONFIG_ID,
      });
      spyOf(flipped, 'financialAccount', 'updateMany', true).mockResolvedValue({ count: 1 });
      reloaded(flipped);

      const result = await repositoryOver(flipped).setAccountActive(
        TENANT,
        VERSION_ID,
        CHILD,
        false,
        OUTBOX
      );

      const flip = spyOf(flipped, 'financialAccount', 'updateMany', true).mock.calls[0][0] as {
        where: Record<string, unknown>;
        data: Record<string, unknown>;
      };
      expect(flip.where).toEqual({
        tenantId: TENANT,
        chartConfigurationId: CONFIG_ID,
        accountIdentityId: CHILD,
        chartConfiguration: { version: { is: { status: 'DRAFT' } } },
      });
      expect(flip.data).toMatchObject({ isActive: false });
      expect(flip.data.updatedAt).toBeInstanceOf(Date);
      expect(result.status).toBe('written');

      const nothing = makePrisma();
      spyOf(nothing, 'financialChartOfAccountsConfiguration', 'findFirst', true).mockResolvedValue({
        id: CONFIG_ID,
      });
      spyOf(nothing, 'financialAccount', 'updateMany', true).mockResolvedValue({ count: 0 });
      expect(
        await repositoryOver(nothing).setAccountActive(TENANT, VERSION_ID, 'x', true, OUTBOX)
      ).toEqual({ status: 'missing' });
    });
  });

  describe('constraint violations: typed by NAME, or rethrown unchanged', () => {
    /** A `P2002` in the CONSTRAINT form — what a hand-written partial index can only produce. */
    function byConstraint(constraint: string): Error & { code: string; meta: unknown } {
      const error = new Error(
        `Unique constraint failed on the constraint: \`${constraint}\``
      ) as Error & { code: string; meta: unknown };
      error.code = 'P2002';
      error.meta = { target: null };
      return error;
    }

    /** A `P2002` in the FIELDS form — what Prisma produces for an index modelled in the schema. */
    function byFields(
      modelName: string,
      fields: string[]
    ): Error & { code: string; meta: unknown } {
      const error = new Error(
        `Unique constraint failed on the fields: (${fields.map((f) => `\`${f}\``).join(',')})`
      ) as Error & { code: string; meta: unknown };
      error.code = 'P2002';
      error.meta = { modelName, target: fields };
      return error;
    }

    it("maps the open-draft index to FS-1's DRAFT_EXISTS — by its NAME, because it is hand-written", async () => {
      const draft = makePrisma();
      spyOf(draft, 'financialConfigurationVersion', 'aggregate', true).mockResolvedValue({
        _max: { versionNumber: 0 },
      });
      spyOf(draft, 'financialConfigurationVersion', 'create', true).mockRejectedValue(
        byConstraint('FinancialConfigurationVersion_open_draft_key')
      );

      await expect(
        repositoryOver(draft).createDraft(
          TENANT,
          null,
          VERSION_ID,
          {
            title: 'x',
            description: null,
            tierCount: 2,
            separator: '.',
            dimensionVersionId: null,
            notes: null,
          },
          null,
          OUTBOX
        )
      ).rejects.toMatchObject({
        response: { code: FINANCIAL_SETTINGS_ERROR.DRAFT_EXISTS, statusCode: 409 },
      });
    });

    it('maps the account-code index by its COLUMNS when the engine reports fields instead of a name', async () => {
      const fake = makePrisma();
      spyOf(fake, 'financialChartOfAccountsConfiguration', 'findFirst', true).mockResolvedValue({
        id: CONFIG_ID,
      });
      spyOf(fake, 'financialAccountTier', 'findFirst', true).mockResolvedValue({ id: TIER2 });
      spyOf(fake, 'financialAccount', 'findFirst', true).mockResolvedValue({ id: ROOT_ROW });
      spyOf(fake, 'financialAccountIdentity', 'create', true).mockResolvedValue({ id: CHILD });
      spyOf(fake, 'financialAccount', 'create', true).mockRejectedValue(
        byFields('FinancialAccount', ['tenant_id', 'chart_configuration_id', 'code'])
      );

      await expect(
        repositoryOver(fake).createAccount(
          TENANT,
          VERSION_ID,
          'user-1',
          {
            accountId: CHILD_ROW,
            stableId: CHILD,
            tierOrdinal: 2,
            parentStableId: ROOT,
            code: '11',
            title: 'x',
            codePath: '1.11.',
            nature: 'DEBIT',
            isPosting: true,
            isControl: false,
            isAggregate: false,
            notes: null,
          },
          OUTBOX
        )
      ).rejects.toMatchObject({
        response: { code: FINANCIAL_CHART_ERROR.CODE_DUPLICATE, statusCode: 409 },
      });
    });

    it('RETHROWS a fields-form violation that names NO model — the column set alone is ambiguous between two tables', async () => {
      // `FinancialAccountTier` and `FinancialAccount` share `(tenant_id, chart_configuration_id, code)`.
      // Without a model there is no honest way to choose between "two rungs with the same code" and "two
      // accounts with the same code", so nothing is chosen.
      const fake = makePrisma();
      spyOf(fake, 'financialChartOfAccountsConfiguration', 'findFirst', true).mockResolvedValue({
        id: CONFIG_ID,
      });
      spyOf(fake, 'financialAccountTier', 'findFirst', true).mockResolvedValue({ id: TIER2 });
      spyOf(fake, 'financialAccount', 'findFirst', true).mockResolvedValue({ id: ROOT_ROW });
      spyOf(fake, 'financialAccountIdentity', 'create', true).mockResolvedValue({ id: CHILD });
      const ambiguous = byFields('', ['tenant_id', 'chart_configuration_id', 'code']);
      (ambiguous.meta as { modelName?: string }).modelName = undefined;
      spyOf(fake, 'financialAccount', 'create', true).mockRejectedValue(ambiguous);

      await expect(
        repositoryOver(fake).createAccount(
          TENANT,
          VERSION_ID,
          'user-1',
          {
            accountId: CHILD_ROW,
            stableId: CHILD,
            tierOrdinal: 2,
            parentStableId: ROOT,
            code: '11',
            title: 'x',
            codePath: '1.11.',
            nature: 'DEBIT',
            isPosting: true,
            isControl: false,
            isAggregate: false,
            notes: null,
          },
          OUTBOX
        )
      ).rejects.toBe(ambiguous);
    });

    it('RETHROWS an unattributable unique violation and any other driver error, unchanged', async () => {
      const unattributable = byConstraint('SomeIndexNobodyDeclared_key');
      const other = Object.assign(new Error('connection reset'), { code: 'P1017' });

      const first = makePrisma();
      spyOf(first, 'financialConfigurationVersion', 'aggregate', true).mockResolvedValue({
        _max: { versionNumber: 0 },
      });
      spyOf(first, 'financialConfigurationVersion', 'create', true).mockRejectedValue(
        unattributable
      );
      await expect(
        repositoryOver(first).createDraft(
          TENANT,
          null,
          VERSION_ID,
          {
            title: 'x',
            description: null,
            tierCount: 2,
            separator: '.',
            dimensionVersionId: null,
            notes: null,
          },
          null,
          OUTBOX
        )
      ).rejects.toBe(unattributable);

      const second = makePrisma();
      spyOf(second, 'financialConfigurationVersion', 'aggregate', true).mockResolvedValue({
        _max: { versionNumber: 0 },
      });
      spyOf(second, 'financialConfigurationVersion', 'create', true).mockRejectedValue(other);
      await expect(
        repositoryOver(second).createDraft(
          TENANT,
          null,
          VERSION_ID,
          {
            title: 'x',
            description: null,
            tierCount: 2,
            separator: '.',
            dimensionVersionId: null,
            notes: null,
          },
          null,
          OUTBOX
        )
      ).rejects.toBe(other);
    });
  });

  /* ==============================================================================================
   * F-002 — THE DRAFT GUARD AT THE WRITE BOUNDARY, FOR ALL FIVE MUTATIONS OF AN EXISTING VERSION
   *
   * WHAT THESE TESTS ARE, AND WHAT ONLY THE DATABASE CAN SAY. They prove the repository ASKS the question
   * in the right ORDER with the right statement: the audit row, then the lock, then the refusal — and that
   * a refusal leaves every write of the path unissued. They cannot prove that a lock SERIALISES anything,
   * because a fake client has no transactions; that is `test/financial-chart-draft-guard.e2e-spec.ts`,
   * which races these same five paths against a real PostgreSQL.
   * ============================================================================================ */

  describe('F-002: the version row is HELD, and a non-DRAFT version is refused AT THE WRITE', () => {
    const PAYLOAD = {
      title: 'کدینگ ۱۴۰۵',
      description: null,
      tierCount: 1,
      separator: '-',
      dimensionVersionId: null,
      notes: null,
    };
    const LADDER = [
      { ordinal: 1, code: '1', title: 'گروه', codeLength: 1, isPostingCapable: false },
    ];
    const ACCOUNT = {
      accountId: CHILD_ROW,
      stableId: CHILD,
      tierOrdinal: 1,
      parentStableId: null,
      code: '1',
      title: 'گروه',
      codePath: '1.',
      nature: 'DEBIT' as const,
      isPosting: false,
      isControl: false,
      isAggregate: true,
      notes: null,
    };
    const PATCH = { code: '12', codePath: '1.12.' };

    /** One mutation, the stubs a happy path needs, and the writes the guard must keep from happening. */
    interface PathCase {
      name: string;
      run: (repository: FinancialChartRepository) => Promise<unknown>;
      arrange: (fake: FakePrisma) => void;
      mutations: ReadonlyArray<readonly [string, string]>;
    }

    const PATHS: readonly PathCase[] = [
      {
        name: 'replacePayload',
        run: (repository) => repository.replacePayload(TENANT, VERSION_ID, NOW, PAYLOAD, OUTBOX),
        arrange: (fake) => {
          spyOf(fake, 'financialConfigurationVersion', 'updateMany', true).mockResolvedValue({
            count: 1,
          });
          spyOf(
            fake,
            'financialChartOfAccountsConfiguration',
            'updateMany',
            true
          ).mockResolvedValue({
            count: 1,
          });
          reloaded(fake);
        },
        mutations: [
          ['financialConfigurationVersion', 'updateMany'],
          ['financialChartOfAccountsConfiguration', 'updateMany'],
        ],
      },
      {
        name: 'writeLadder',
        run: (repository) => repository.writeLadder(TENANT, VERSION_ID, LADDER, OUTBOX),
        arrange: (fake) => {
          spyOf(fake, 'financialChartOfAccountsConfiguration', 'findFirst', true).mockResolvedValue(
            {
              id: CONFIG_ID,
            }
          );
          spyOf(
            fake,
            'financialChartOfAccountsConfiguration',
            'updateMany',
            true
          ).mockResolvedValue({
            count: 1,
          });
          spyOf(fake, 'financialAccountTier', 'findMany', true).mockResolvedValue([]);
          reloaded(fake);
        },
        mutations: [
          ['financialAccountTier', 'upsert'],
          ['financialAccountTier', 'deleteMany'],
          ['financialChartOfAccountsConfiguration', 'updateMany'],
        ],
      },
      {
        name: 'createAccount',
        run: (repository) =>
          repository.createAccount(TENANT, VERSION_ID, 'user-1', ACCOUNT, OUTBOX),
        arrange: (fake) => {
          spyOf(fake, 'financialChartOfAccountsConfiguration', 'findFirst', true).mockResolvedValue(
            {
              id: CONFIG_ID,
            }
          );
          spyOf(fake, 'financialAccountTier', 'findFirst', true).mockResolvedValue({ id: TIER2 });
          spyOf(fake, 'financialAccountIdentity', 'create', true).mockResolvedValue({ id: CHILD });
          reloaded(fake);
        },
        mutations: [
          ['financialAccountIdentity', 'create'],
          ['financialAccount', 'create'],
        ],
      },
      {
        name: 'updateAccount',
        run: (repository) => repository.updateAccount(TENANT, VERSION_ID, CHILD, PATCH, OUTBOX),
        arrange: (fake) => {
          spyOf(fake, 'financialChartOfAccountsConfiguration', 'findFirst', true).mockResolvedValue(
            {
              id: CONFIG_ID,
            }
          );
          spyOf(fake, 'financialAccount', 'findFirst', true).mockResolvedValue({ id: CHILD_ROW });
          spyOf(fake, 'financialAccount', 'updateMany', true).mockResolvedValue({ count: 1 });
          reloaded(fake);
        },
        mutations: [['financialAccount', 'updateMany']],
      },
      {
        name: 'setAccountActive',
        run: (repository) => repository.setAccountActive(TENANT, VERSION_ID, CHILD, false, OUTBOX),
        arrange: (fake) => {
          spyOf(fake, 'financialChartOfAccountsConfiguration', 'findFirst', true).mockResolvedValue(
            {
              id: CONFIG_ID,
            }
          );
          spyOf(fake, 'financialAccount', 'updateMany', true).mockResolvedValue({ count: 1 });
          reloaded(fake);
        },
        mutations: [['financialAccount', 'updateMany']],
      },
    ];

    for (const path of PATHS) {
      it(`${path.name}: refuses a VALIDATED version with the domain 409, and writes NOTHING`, async () => {
        const fake = makePrisma();
        path.arrange(fake);
        // The row this tenant holds is no longer a DRAFT — the state a service read a moment ago cannot see.
        spyOf(fake, RAW_MODEL, 'queryRaw', true).mockResolvedValue([
          { id: VERSION_ID, status: 'VALIDATED' },
        ]);

        await expect(path.run(repositoryOver(fake))).rejects.toMatchObject({
          response: {
            statusCode: 409,
            code: FINANCIAL_SETTINGS_ERROR.NOT_EDITABLE,
            status: 'VALIDATED',
          },
        });

        // THE ORDER THAT MAKES THE ROLLBACK FALSIFIABLE: the audit row is written FIRST, the lock follows it,
        // and every write of this path is absent — because the transaction was thrown out whole.
        const order = touched(fake);
        expect(order.indexOf('auditOutbox.create')).toBeGreaterThanOrEqual(0);
        expect(order.indexOf('$queryRaw.queryRaw')).toBeGreaterThan(
          order.indexOf('auditOutbox.create')
        );
        for (const [model, method] of path.mutations) {
          expect(spyOf(fake, model, method, true)).not.toHaveBeenCalled();
        }
      });

      it(`${path.name}: answers \`missing\` when this tenant holds no such version — and writes NOTHING`, async () => {
        const fake = makePrisma();
        path.arrange(fake);
        // `[]` is the ONE answer for a foreign id, an absent id and a wrong-SCOPE id alike.
        spyOf(fake, RAW_MODEL, 'queryRaw', true).mockResolvedValue([]);

        await expect(path.run(repositoryOver(fake))).resolves.toEqual({ status: 'missing' });
        for (const [model, method] of path.mutations) {
          expect(spyOf(fake, model, method, true)).not.toHaveBeenCalled();
        }
      });

      it(`${path.name}: refuses VALIDATED, PUBLISHED and ARCHIVED alike, stamping the held status`, async () => {
        for (const status of ['VALIDATED', 'PUBLISHED', 'ARCHIVED'] as const) {
          const fake = makePrisma();
          path.arrange(fake);
          spyOf(fake, RAW_MODEL, 'queryRaw', true).mockResolvedValue([{ id: VERSION_ID, status }]);
          await expect(path.run(repositoryOver(fake))).rejects.toMatchObject({
            response: {
              statusCode: 409,
              code: FINANCIAL_SETTINGS_ERROR.NOT_EDITABLE,
              status,
            },
          });
        }
      });
    }
    it('names the tenant, the id and the SCOPE in the lock — a dimension version is not lockable here', async () => {
      const fake = makePrisma();
      PATHS[0].arrange(fake);
      await repositoryOver(fake).replacePayload(TENANT, VERSION_ID, NOW, PAYLOAD, OUTBOX);

      const sql = lockedSql(fake);
      expect(sql).toContain('FOR UPDATE');
      expect(sql).toContain('"tenant_id" = $?');
      expect(sql).toContain('"id" = $? ::uuid');
      expect(sql).toContain('"scope"::text = $?');
      // THE BINDINGS, not only the shape: tenant, version and CHART scope are the three values the lock was
      // given, and they are what make a foreign tenant's id and a dimension version's id unholdable here.
      expect(lockedValues(fake)).toEqual([TENANT, VERSION_ID, FINANCIAL_CHART_SCOPE]);
    });

    it('rethrows a driver failure raised BY the lock, unchanged — it is not a business refusal', async () => {
      const failure = Object.assign(new Error('connection reset'), { code: 'P1017' });
      const fake = makePrisma();
      PATHS[0].arrange(fake);
      spyOf(fake, RAW_MODEL, 'queryRaw', true).mockRejectedValue(failure);

      await expect(
        repositoryOver(fake).replacePayload(TENANT, VERSION_ID, NOW, PAYLOAD, OUTBOX)
      ).rejects.toBe(failure);
    });

    it('turns a zero-count conditional write into the typed answer, not a silent success', async () => {
      // `tierCount` and the account patch are conditional statements now: a zero count means the row they
      // address is not there, which is this file's `missing` — never a success nobody observed.
      const ladder = makePrisma();
      spyOf(ladder, 'financialChartOfAccountsConfiguration', 'findFirst', true).mockResolvedValue({
        id: CONFIG_ID,
      });
      spyOf(ladder, 'financialAccountTier', 'findMany', true).mockResolvedValue([]);
      spyOf(ladder, 'financialChartOfAccountsConfiguration', 'updateMany', true).mockResolvedValue({
        count: 0,
      });
      await expect(
        repositoryOver(ladder).writeLadder(TENANT, VERSION_ID, LADDER, OUTBOX)
      ).resolves.toEqual({ status: 'missing' });

      const patch = makePrisma();
      spyOf(patch, 'financialChartOfAccountsConfiguration', 'findFirst', true).mockResolvedValue({
        id: CONFIG_ID,
      });
      spyOf(patch, 'financialAccount', 'findFirst', true).mockResolvedValue({ id: CHILD_ROW });
      spyOf(patch, 'financialAccount', 'updateMany', true).mockResolvedValue({ count: 0 });
      await expect(
        repositoryOver(patch).updateAccount(TENANT, VERSION_ID, CHILD, PATCH, OUTBOX)
      ).resolves.toEqual({ status: 'missing' });
    });

    it('does NOT let an unrelated edit move the CAS stamp — only the payload route writes the version row', async () => {
      // `updatedAt` on the VERSION is the compare-and-set token of the payload route (§4.4.1). A ladder, an
      // account create, an account patch and a flip must leave it alone, or a client's fresh stamp would be
      // refused after an edit it never made. This is why the lock writes NO column of the version row and the
      // state predicate travels on the CHILD — asserted here so that a later «touch the row while we hold it»
      // cannot be added without failing a test that says out loud what it would break.
      for (const path of PATHS.slice(1)) {
        const fake = makePrisma();
        path.arrange(fake);
        await path.run(repositoryOver(fake));
        expect(
          spyOf(fake, 'financialConfigurationVersion', 'updateMany', true)
        ).not.toHaveBeenCalled();
      }
    });
  });

  describe('static structure of the file itself', () => {
    const source = readFileSync(join(__dirname, 'chart.repository.ts'), 'utf8');

    it('mints an identity in EXACTLY ONE place — the account a human creates', () => {
      // §4.3 row 12: a clone mints nothing. That claim is only as good as the number of mint sites, so the
      // number is asserted here rather than merely described in a comment.
      const mints = source.match(/financialAccountIdentity\.create\(/g) ?? [];
      expect(mints).toHaveLength(1);
    });

    it('wraps EVERY write in `$transaction`, and owns exactly ONE raw statement — the row lock', () => {
      const transactions = source.match(/this\.prisma\.\$transaction\(/g) ?? [];
      // createDraft, replacePayload, writeLadder, createAccount, updateAccount, setAccountActive.
      expect(transactions).toHaveLength(6);
      // F-002: a row lock cannot be expressed in Prisma's own vocabulary, so it is raw — and the NUMBER of
      // raw statements is asserted exactly as the mint sites are. One definition, used by every mutation;
      // and still no `$executeRaw` anywhere, because a `replace()` over a materialised path remains the one
      // statement this file refuses to own.
      const rawLocks = source.match(/\$queryRaw</g) ?? [];
      expect(rawLocks).toHaveLength(1);
      expect(source).not.toMatch(/\$executeRaw/);
      const lock = /async function lockVersion[\s\S]*?\n\}/.exec(source)?.[0] ?? '';
      expect(lock).toContain('FOR UPDATE');
      expect(lock).toContain('"tenant_id" = ${tenantId}');
      expect(lock).toContain('"id" = ${versionId}::uuid');
      expect(lock).toContain('"scope"::text = ${FINANCIAL_CHART_SCOPE}');
    });

    it('holds the version row in ALL FIVE mutations of an existing version — and NOT in createDraft', () => {
      // THE GUARD ON THE GUARD: a sixth mutation added later without the lock is the defect this counts
      // against, so the number is asserted rather than each call being trusted to its own comment.
      const held = source.match(/await holdDraftVersion\(tx, tenantId, versionId\)/g) ?? [];
      expect(held).toHaveLength(5);
      const create = /async createDraft\([\s\S]*?\n {2}\}/.exec(source)?.[0] ?? '';
      expect(create).not.toBe('');
      expect(create).not.toContain('holdDraftVersion');
      expect(create).not.toContain('$queryRaw');
    });

    it('opens EVERY transaction with the audit row', () => {
      const writers = source.match(/await writeOutbox\(tx, outbox\);/g) ?? [];
      expect(writers).toHaveLength(6);
    });
  });
});
