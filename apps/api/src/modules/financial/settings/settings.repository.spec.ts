/**
 * FS-1 CLOSURE (F-001 / F-003) — THE WRITE BOUNDARY, MEASURED.
 *
 * WHAT THIS FILE IS FOR, AND WHAT IT IS NOT FOR
 * ---------------------------------------------
 * It pins the two properties that were MISSING before the closure, at the level where they can be
 * observed without a database: the ORDER of the statements a mutating method issues, and the SHAPE of
 * every `where` it writes through. Both were the defects.
 *
 *   F-001 — the payload replaces used to write first and ask nothing. Here they must (1) take the
 *   version row's lock as their FIRST statement, (2) judge the status that lock re-read, and (3) name
 *   `status` in the statement that writes the payload. The order assertion is the point: a lock taken
 *   after the first mutation would prove nothing at all.
 *
 *   F-003 — `stampTransition` used to write any status onto any status, and `publish` used to flip
 *   without asking what it was flipping. Each must now carry the from-states the lifecycle table
 *   allows, and each known conflict must arrive as the domain's typed answer.
 *
 * WHAT IT DOES NOT PROVE: that two CONNECTIONS racing really serialise. That is a database question,
 * and `test/financial-settings-immutability.e2e-spec.ts` answers it against a real PostgreSQL with two
 * genuinely independent transactions. This file proves the code asks the right question in the right
 * order; the E2E proves the database answers it.
 */
import { FinancialSettingsRepository } from './settings.repository';
import type { FinancialPrismaService } from '../database/financial-prisma.service';
import type { Prisma } from '../../../generated/financial-client';

/** One statement the repository issued, in the order it was issued. */
interface Issued {
  model: string;
  method: string;
  args: Record<string, unknown>;
}

/** What each delegate answers. Anything not stated answers the common default below. */
interface TxSpec {
  /** The row the `FOR UPDATE` read returns — `undefined` means "no row of this tenant". */
  locked?: { id: string; status: string; scope: string };
  /** Whatever the `PUBLISHED`-with-open-end read answers (the incumbent, or nothing). */
  incumbent?: { id: string } | null;
  entitySettings?: { id: string } | null;
  fiscalCalendar?: { id: string } | null;
  entityClaim?: number;
  fiscalClaim?: number;
  versionWrite?: number;
  stamp?: number;
  flip?: number;
  loaded?: unknown;
  /** A statement that FAILS, so the translation of a refused write can be measured. */
  fail?: { model: string; method: string; error: unknown };
}

const DRAFT_VERSION = { id: 'v-1', status: 'DRAFT', scope: 'ENTITY_SETTINGS' };

/**
 * A transaction client that RECORDS every statement and answers from `spec`.
 *
 * Deliberately not a mock library: the assertions here are about sequence and predicate shape, and a
 * plain recorder makes both legible — and, for the order test, makes the sequence the actual subject
 * of the assertion rather than a side effect of mock bookkeeping.
 */
function makeTx(spec: TxSpec, issued: Issued[]): Prisma.TransactionClient {
  const note =
    (model: string, method: string) =>
    (args: unknown): void => {
      issued.push({ model, method, args: (args ?? {}) as Record<string, unknown> });
      const fail = spec.fail;
      if (fail !== undefined && fail.model === model && fail.method === method) throw fail.error;
    };

  const delegate = (model: string, results: Record<string, unknown>): Record<string, unknown> => ({
    findFirst: (args: unknown) => {
      note(model, 'findFirst')(args);
      return Promise.resolve(results.findFirst ?? null);
    },
    findFirstOrThrow: (args: unknown) => {
      note(model, 'findFirstOrThrow')(args);
      return Promise.resolve(results.findFirstOrThrow ?? null);
    },
    update: (args: unknown) => {
      note(model, 'update')(args);
      return Promise.resolve(results.update ?? results.findFirstOrThrow ?? null);
    },
    updateMany: (args: unknown) => {
      note(model, 'updateMany')(args);
      return Promise.resolve({ count: results.updateMany ?? 1 });
    },
    deleteMany: (args: unknown) => {
      note(model, 'deleteMany')(args);
      return Promise.resolve({ count: results.deleteMany ?? 1 });
    },
    createMany: (args: unknown) => {
      note(model, 'createMany')(args);
      return Promise.resolve({ count: results.createMany ?? 1 });
    },
    create: (args: unknown) => {
      note(model, 'create')(args);
      return Promise.resolve(results.create ?? null);
    },
    aggregate: (args: unknown) => {
      note(model, 'aggregate')(args);
      return Promise.resolve({ _max: { versionNumber: 1 } });
    },
  });

  const tx: Record<string, unknown> = {
    $queryRaw: (strings: TemplateStringsArray, ...values: unknown[]) => {
      note('$queryRaw', 'lock')({ sql: strings.join('${}'), values });
      return Promise.resolve(spec.locked === undefined ? [] : [spec.locked]);
    },
    financialConfigurationVersion: delegate('financialConfigurationVersion', {
      findFirst: spec.incumbent ?? null,
      findFirstOrThrow: spec.loaded ?? { id: 'v-1', status: 'DRAFT' },
      updateMany: spec.versionWrite ?? spec.stamp ?? spec.flip ?? 1,
      update: spec.loaded ?? { id: 'v-1' },
      create: { id: 'v-new', scope: 'ENTITY_SETTINGS', status: 'DRAFT' },
    }),
    financialEntitySettings: delegate('financialEntitySettings', {
      findFirst: spec.entitySettings === undefined ? { id: 'es-1' } : spec.entitySettings,
      updateMany: spec.entityClaim ?? 1,
      create: { id: 'es-1' },
    }),
    financialEntityCurrency: delegate('financialEntityCurrency', {}),
    financialFiscalCalendarConfiguration: delegate('financialFiscalCalendarConfiguration', {
      findFirst: spec.fiscalCalendar === undefined ? { id: 'fc-1' } : spec.fiscalCalendar,
      updateMany: spec.fiscalClaim ?? 1,
      create: { id: 'fc-1' },
    }),
  };

  return tx as unknown as Prisma.TransactionClient;
}

/** The sequence of `model.method` strings, so an order claim can be one line. */
function sequence(issued: Issued[]): string[] {
  return issued.map((entry) => `${entry.model}.${entry.method}`);
}

/** The one statement matching `model.method` — fails loudly when there is not exactly one. */
function only(issued: Issued[], model: string, method: string): Record<string, unknown> {
  const found = issued.filter((entry) => entry.model === model && entry.method === method);
  expect(found).toHaveLength(1);
  return found[0].args;
}

/** A repository whose one transaction runs against a recorded client. */
function makeRepository(spec: TxSpec): {
  repository: FinancialSettingsRepository;
  issued: Issued[];
} {
  const issued: Issued[] = [];
  const prisma = {
    $transaction: (run: (tx: Prisma.TransactionClient) => Promise<unknown>) =>
      run(makeTx(spec, issued)),
  } as unknown as FinancialPrismaService;
  return { repository: new FinancialSettingsRepository(prisma), issued };
}

describe('configuration natural Book scope reads', () => {
  const book = {
    bookLegalEntityId: '11111111-1111-4111-8111-111111111111',
    bookFramework: 'TEST_FRAMEWORK',
  };
  const tenant = { bookLegalEntityId: null, bookFramework: null };
  function reader() {
    const findFirst = jest.fn().mockResolvedValue(null);
    const findMany = jest.fn().mockResolvedValue([]);
    const prisma = {
      financialConfigurationVersion: { findFirst, findMany },
    } as unknown as FinancialPrismaService;
    return { repository: new FinancialSettingsRepository(prisma), findFirst, findMany };
  }

  it('keeps ordinary Tenant lists separate from Book versions', async () => {
    const { repository, findMany } = reader();
    await repository.listVersions('tenant-1');
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { tenantId: 'tenant-1', ...tenant } })
    );
  });

  it('keeps a Tenant current-version lookup from resolving an arbitrary Book row', async () => {
    const { repository, findFirst } = reader();
    await repository.findInForce('tenant-1', 'ACCOUNTING_RULES', new Date('2026-11-14'));
    expect(findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining(tenant) })
    );
  });

  it('requires both opaque Book scope columns on a Book draft lookup', async () => {
    const { repository, findFirst } = reader();
    await repository.findDraft('tenant-1', 'ACCOUNTING_RULES', book);
    expect(findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { tenantId: 'tenant-1', scope: 'ACCOUNTING_RULES', status: 'DRAFT', ...book },
      })
    );
  });

  it('partitions Book history using the same natural scope pair', async () => {
    const { repository, findMany } = reader();
    await repository.listVersions('tenant-1', { scope: 'ACCOUNTING_RULES' }, book);
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { tenantId: 'tenant-1', scope: 'ACCOUNTING_RULES', ...book },
      })
    );
  });
});

const ENTITY_PAYLOAD = {
  legalName: 'Test Company',
  baseCurrency: 'IRR',
  displayCurrency: 'IRR',
  currencyDisplayPolicy: 'BASE_ONLY',
  decimalPrecision: 0,
  numberFormat: 'PLAIN',
  calendarSystem: 'JALALI',
  exchangeRateEntryMode: 'MANUAL',
  activeBranchName: null,
  currencies: [{ code: 'IRR', label: 'Rial', isBase: true }],
} as unknown as Parameters<FinancialSettingsRepository['replaceEntitySettingsPayload']>[2];

const FISCAL_PAYLOAD = {
  fiscalYear: 1404,
  startMonth: 1,
  startDay: 1,
  periodCount: 12,
  hasAdjustmentPeriod: false,
} as unknown as Parameters<FinancialSettingsRepository['replaceFiscalCalendarPayload']>[2];

/** The `where` of a statement, as the statement actually issued it. */
function whereOf(args: Record<string, unknown>): Record<string, unknown> {
  return args.where as Record<string, unknown>;
}

describe('FS-1 write boundary — F-001: a payload replace asks the database, not the caller', () => {
  it('takes the version row LOCK as its first statement, before any payload read or write', async () => {
    const { repository, issued } = makeRepository({ locked: DRAFT_VERSION });

    await repository.replaceEntitySettingsPayload('t-1', 'v-1', ENTITY_PAYLOAD, null);

    // The lock is the only statement that can answer "which tenant, which state", so nothing may
    // precede it — and the payload read that depends on its answer must come after it.
    expect(sequence(issued)[0]).toBe('$queryRaw.lock');
    expect(sequence(issued).indexOf('$queryRaw.lock')).toBeLessThan(
      sequence(issued).indexOf('financialEntitySettings.findFirst')
    );
  });

  it('judges the status the LOCK re-read, and writes nothing when it is not DRAFT', async () => {
    for (const status of ['VALIDATED', 'PUBLISHED', 'ARCHIVED']) {
      const { repository, issued } = makeRepository({
        locked: { id: 'v-1', status, scope: 'ENTITY_SETTINGS' },
      });

      await expect(
        repository.replaceEntitySettingsPayload('t-1', 'v-1', ENTITY_PAYLOAD, null)
      ).rejects.toMatchObject({
        status: 409,
        response: { code: 'FINANCIAL_SETTINGS_NOT_EDITABLE', status },
      });

      // ONLY THE LOCK RAN. A refusal that had written first would leave its own rollback to prove it.
      expect(sequence(issued)).toEqual(['$queryRaw.lock']);
    }
  });

  it('answers null for a version that is not this tenant&apos;s, writing nothing', async () => {
    const { repository, issued } = makeRepository({ locked: undefined });

    await expect(
      repository.replaceEntitySettingsPayload('t-1', 'v-foreign', ENTITY_PAYLOAD, null)
    ).resolves.toBeNull();

    expect(sequence(issued)).toEqual(['$queryRaw.lock']);
  });

  it('names the DRAFT state in the statements that write', async () => {
    const { repository, issued } = makeRepository({ locked: DRAFT_VERSION });

    await repository.replaceEntitySettingsPayload('t-1', 'v-1', ENTITY_PAYLOAD, 'note');

    expect(whereOf(only(issued, 'financialEntitySettings', 'updateMany'))).toMatchObject({
      tenantId: 't-1',
      versionId: 'v-1',
      version: { is: { status: 'DRAFT' } },
    });
    // The version's own note is written under the same predicate, not merely under the tenant.
    expect(whereOf(only(issued, 'financialConfigurationVersion', 'updateMany'))).toMatchObject({
      tenantId: 't-1',
      id: 'v-1',
      status: 'DRAFT',
    });
  });

  it('claims the payload BEFORE touching the currency set, so no half-written pair can commit', async () => {
    const { repository, issued } = makeRepository({ locked: DRAFT_VERSION });

    await repository.replaceEntitySettingsPayload('t-1', 'v-1', ENTITY_PAYLOAD, null);

    const seq = sequence(issued);
    expect(seq.indexOf('financialEntitySettings.updateMany')).toBeLessThan(
      seq.indexOf('financialEntityCurrency.deleteMany')
    );
    expect(seq.indexOf('financialEntityCurrency.deleteMany')).toBeLessThan(
      seq.indexOf('financialEntityCurrency.createMany')
    );
  });

  it('answers null when the payload row is gone, because the lock removed the other cause', async () => {
    const { repository } = makeRepository({ locked: DRAFT_VERSION, entityClaim: 0 });

    await expect(
      repository.replaceEntitySettingsPayload('t-1', 'v-1', ENTITY_PAYLOAD, null)
    ).resolves.toBeNull();
  });

  it('guards the FISCAL_CALENDAR replace exactly the same way', async () => {
    const { repository, issued } = makeRepository({
      locked: { id: 'v-2', status: 'DRAFT', scope: 'FISCAL_CALENDAR' },
    });

    await repository.replaceFiscalCalendarPayload('t-1', 'v-2', FISCAL_PAYLOAD, null);

    expect(sequence(issued)[0]).toBe('$queryRaw.lock');
    expect(
      whereOf(only(issued, 'financialFiscalCalendarConfiguration', 'updateMany'))
    ).toMatchObject({
      tenantId: 't-1',
      versionId: 'v-2',
      version: { is: { status: 'DRAFT' } },
    });
  });
});

describe('FS-1 write boundary — F-003: transitions carry their from-state', () => {
  it('refuses a transition the lifecycle does not allow, at the write', async () => {
    // PUBLISHED -> VALIDATED is not in `FINANCIAL_CONFIGURATION_TRANSITIONS`, and used to be written
    // anyway whenever the service's read had gone stale.
    const { repository, issued } = makeRepository({
      locked: { id: 'v-1', status: 'PUBLISHED', scope: 'ENTITY_SETTINGS' },
    });

    await expect(
      repository.stampTransition('t-1', 'v-1', 'VALIDATED', { validatedAt: new Date() })
    ).rejects.toMatchObject({
      status: 409,
      response: { code: 'FINANCIAL_SETTINGS_NOT_EDITABLE', status: 'PUBLISHED' },
    });

    expect(sequence(issued)).toEqual(['$queryRaw.lock']);
  });

  it('writes the stamp under the from-states the ONE lifecycle table states', async () => {
    const { repository, issued } = makeRepository({ locked: DRAFT_VERSION });

    await repository.stampTransition('t-1', 'v-1', 'VALIDATED', {
      validatedAt: new Date(),
      validatedByUserId: 'u-1',
    });

    expect(whereOf(only(issued, 'financialConfigurationVersion', 'updateMany'))).toMatchObject({
      tenantId: 't-1',
      id: 'v-1',
      status: { in: ['DRAFT'] },
    });
  });

  it('lets ARCHIVED be reached from any state the table permits — derived, not retyped', async () => {
    for (const status of ['DRAFT', 'VALIDATED', 'APPROVED', 'PUBLISHED']) {
      const { repository, issued } = makeRepository({
        locked: { id: 'v-1', status, scope: 'ENTITY_SETTINGS' },
      });

      await repository.stampTransition('t-1', 'v-1', 'ARCHIVED', { archivedAt: new Date() });

      expect(whereOf(only(issued, 'financialConfigurationVersion', 'updateMany'))).toMatchObject({
        status: { in: ['DRAFT', 'VALIDATED', 'APPROVED', 'PUBLISHED'] },
      });
    }
  });

  it('refuses when the version row is gone rather than stamping nothing quietly', async () => {
    const { repository } = makeRepository({ locked: undefined });

    await expect(
      repository.stampTransition('t-1', 'v-1', 'VALIDATED', { validatedAt: new Date() })
    ).rejects.toMatchObject({
      status: 404,
      response: { code: 'FINANCIAL_SETTINGS_VERSION_NOT_FOUND' },
    });
  });
});

describe('FS-1 write boundary — F-003: publish asks what it is publishing', () => {
  it('refuses a target that is not VALIDATED, writing nothing', async () => {
    for (const status of ['DRAFT', 'PUBLISHED', 'ARCHIVED']) {
      const { repository, issued } = makeRepository({
        locked: { id: 'v-2', status, scope: 'ENTITY_SETTINGS' },
      });

      await expect(
        repository.publish('t-1', 'v-2', new Date('2026-01-01'), 'u-1', new Date())
      ).rejects.toMatchObject({
        status: 409,
        response: { code: 'FINANCIAL_SETTINGS_NOT_EDITABLE', status },
      });

      expect(sequence(issued)).toEqual(['$queryRaw.lock']);
    }
  });

  it('closes the incumbent BEFORE flipping the successor — the order the in-force index demands', async () => {
    const { repository, issued } = makeRepository({
      locked: { id: 'v-2', status: 'APPROVED', scope: 'ENTITY_SETTINGS' },
      incumbent: { id: 'v-1' },
      loaded: { id: 'v-2', status: 'PUBLISHED', scope: 'ENTITY_SETTINGS' },
    });

    await repository.publish('t-1', 'v-2', new Date('2026-01-01'), 'u-1', new Date());

    const seq = sequence(issued);
    const closed = seq.indexOf('financialConfigurationVersion.update');
    const flipped = seq.indexOf('financialConfigurationVersion.updateMany');
    expect(closed).toBeGreaterThan(-1);
    expect(flipped).toBeGreaterThan(-1);
    expect(closed).toBeLessThan(flipped);
    expect(seq[0]).toBe('$queryRaw.lock');
  });

  it('flips under the from-state predicate, never unconditionally', async () => {
    const { repository, issued } = makeRepository({
      locked: { id: 'v-2', status: 'APPROVED', scope: 'ENTITY_SETTINGS' },
      loaded: { id: 'v-2', status: 'PUBLISHED', scope: 'ENTITY_SETTINGS' },
    });

    await repository.publish('t-1', 'v-2', new Date('2026-01-01'), 'u-1', new Date());

    expect(whereOf(only(issued, 'financialConfigurationVersion', 'updateMany'))).toMatchObject({
      tenantId: 't-1',
      id: 'v-2',
      // DERIVED from `FINANCIAL_CONFIGURATION_TRANSITIONS`, which is what this test's name claims: the
      // states the table lets reach PUBLISHED. Since WP-03 step 5 removed the provisional
      // VALIDATED -> PUBLISHED edge, APPROVED is the ONLY one — publication always follows a
      // recorded approval.
      status: { in: ['APPROVED'] },
    });
  });

  it('refuses to publish a VALIDATED version — approval is the only door now', async () => {
    const { repository, issued } = makeRepository({
      locked: { id: 'v-3', status: 'VALIDATED', scope: 'ENTITY_SETTINGS' },
    });

    await expect(
      repository.publish('t-1', 'v-3', new Date('2026-01-01'), 'u-1', new Date())
    ).rejects.toMatchObject({
      status: 409,
      response: { code: 'FINANCIAL_SETTINGS_NOT_EDITABLE', status: 'VALIDATED' },
    });
    expect(sequence(issued)).toEqual(['$queryRaw.lock']);
  });

  it('stamps APPROVED under the from-state predicate with the approval evidence', async () => {
    const { repository, issued } = makeRepository({
      locked: { id: 'v-4', status: 'VALIDATED', scope: 'ENTITY_SETTINGS' },
    });

    const approvedAt = new Date('2026-02-02T00:00:00.000Z');
    await repository.stampTransition('t-1', 'v-4', 'APPROVED', {
      approvedAt,
      approvedByUserId: 'u-approver',
    });

    const write = only(issued, 'financialConfigurationVersion', 'updateMany');
    expect(whereOf(write)).toMatchObject({
      tenantId: 't-1',
      id: 'v-4',
      status: { in: ['VALIDATED'] },
    });
    expect(write.data).toMatchObject({
      status: 'APPROVED',
      approvedAt,
      approvedByUserId: 'u-approver',
    });
  });
});

/** A `P2002` in the shape the driver reports when PostgreSQL names the CONSTRAINT. */
function uniqueByName(constraint: string): unknown {
  return {
    code: 'P2002',
    clientVersion: 'test',
    meta: {},
    message: `Unique constraint failed on the constraint: \`${constraint}\``,
  };
}

/** A `P2002` in the shape the driver reports when it names the FIELDS instead. */
function uniqueByColumns(columns: readonly string[]): unknown {
  return {
    code: 'P2002',
    clientVersion: 'test',
    meta: { target: [...columns] },
    message: `Unique constraint failed on the fields: (${columns.map((c) => `\`${c}\``).join(',')})`,
  };
}

describe('FS-1 write boundary — F-003: a refused write arrives as the domain&apos;s answer', () => {
  it('answers FINANCIAL_SETTINGS_DRAFT_EXISTS when a create loses the open-draft race', async () => {
    const { repository } = makeRepository({
      fail: {
        model: 'financialConfigurationVersion',
        method: 'create',
        error: uniqueByName('FinancialConfigurationVersion_open_draft_key'),
      },
    });

    await expect(
      repository.createEntitySettingsVersion('t-1', 'u-1', ENTITY_PAYLOAD, null)
    ).rejects.toMatchObject({
      status: 409,
      response: { code: 'FINANCIAL_SETTINGS_DRAFT_EXISTS', scope: 'ENTITY_SETTINGS' },
    });
  });

  it('answers the same when the driver names only the COLUMNS', async () => {
    const { repository } = makeRepository({
      fail: {
        model: 'financialConfigurationVersion',
        method: 'create',
        error: uniqueByColumns(['tenant_id', 'scope', 'book_legal_entity_id', 'book_framework']),
      },
    });

    await expect(
      repository.createEntitySettingsVersion('t-1', 'u-1', ENTITY_PAYLOAD, null)
    ).rejects.toMatchObject({ response: { code: 'FINANCIAL_SETTINGS_DRAFT_EXISTS' } });
  });

  it('answers FINANCIAL_SETTINGS_IN_FORCE when a publish loses the in-force race', async () => {
    const { repository } = makeRepository({
      locked: { id: 'v-2', status: 'APPROVED', scope: 'ENTITY_SETTINGS' },
      incumbent: { id: 'v-1' },
      fail: {
        model: 'financialConfigurationVersion',
        method: 'updateMany',
        error: uniqueByName('FinancialConfigurationVersion_in_force_key'),
      },
    });

    await expect(
      repository.publish('t-1', 'v-2', new Date('2026-01-01'), 'u-1', new Date())
    ).rejects.toMatchObject({
      status: 409,
      response: { code: 'FINANCIAL_SETTINGS_IN_FORCE', scope: 'ENTITY_SETTINGS' },
    });
  });

  it('disambiguates the two same-column indexes by the ACT, not by a guess', async () => {
    // The FOUR columns `(tenant_id, scope, book_legal_entity_id, book_framework)` are the column set of
    // BOTH partial indexes since ADR-0007 `§P§17-A` recreated them book-aware. During a PUBLISH the only
    // one that can fire is `in_force_key`; during a CREATE, only `open_draft_key`. Same columns — the
    // answer is decided by what was being done.
    const { repository } = makeRepository({
      locked: { id: 'v-2', status: 'APPROVED', scope: 'ENTITY_SETTINGS' },
      fail: {
        model: 'financialConfigurationVersion',
        method: 'updateMany',
        error: uniqueByColumns(['scope', 'tenant_id', 'book_legal_entity_id', 'book_framework']),
      },
    });

    await expect(
      repository.publish('t-1', 'v-2', new Date('2026-01-01'), 'u-1', new Date())
    ).rejects.toMatchObject({ response: { code: 'FINANCIAL_SETTINGS_IN_FORCE' } });
  });

  it('answers 404 for a version that vanished under a replace (P2025)', async () => {
    const { repository } = makeRepository({
      locked: DRAFT_VERSION,
      fail: {
        model: 'financialEntitySettings',
        method: 'updateMany',
        error: { code: 'P2025', clientVersion: 'test', message: 'Record to update not found.' },
      },
    });

    await expect(
      repository.replaceEntitySettingsPayload('t-1', 'v-1', ENTITY_PAYLOAD, null)
    ).rejects.toMatchObject({
      status: 404,
      response: { code: 'FINANCIAL_SETTINGS_VERSION_NOT_FOUND', id: 'v-1' },
    });
  });

  it('answers 404 for a broken version/payload foreign key (P2003)', async () => {
    const { repository } = makeRepository({
      locked: DRAFT_VERSION,
      fail: {
        model: 'financialEntityCurrency',
        method: 'createMany',
        error: {
          code: 'P2003',
          clientVersion: 'test',
          message:
            'Foreign key constraint violated on the constraint: `FinancialEntityCurrency_tenantId_entitySettingsId_fkey`',
        },
      },
    });

    await expect(
      repository.replaceEntitySettingsPayload('t-1', 'v-1', ENTITY_PAYLOAD, null)
    ).rejects.toMatchObject({ status: 404 });
  });

  it('RE-THROWS an unattributable unique violation rather than inventing a refusal', async () => {
    const foreign = uniqueByName('SomeOtherTable_tenantId_id_key');
    const { repository } = makeRepository({
      fail: { model: 'financialConfigurationVersion', method: 'create', error: foreign },
    });

    await expect(
      repository.createEntitySettingsVersion('t-1', 'u-1', ENTITY_PAYLOAD, null)
    ).rejects.toBe(foreign);
  });

  it('RE-THROWS an unexpected failure, message and code intact', async () => {
    const unexpected = {
      code: 'P2010',
      clientVersion: 'test',
      message: 'Raw query failed. Code: `42P01`. Message: `relation does not exist`',
    };
    const { repository } = makeRepository({
      fail: { model: 'financialConfigurationVersion', method: 'create', error: unexpected },
    });

    await expect(
      repository.createEntitySettingsVersion('t-1', 'u-1', ENTITY_PAYLOAD, null)
    ).rejects.toBe(unexpected);
  });

  it('does NOT dress a create failure as a 404 about a version nobody named', async () => {
    const gone = { code: 'P2025', clientVersion: 'test', message: 'Record to update not found.' };
    const { repository } = makeRepository({
      fail: { model: 'financialConfigurationVersion', method: 'create', error: gone },
    });

    await expect(
      repository.createEntitySettingsVersion('t-1', 'u-1', ENTITY_PAYLOAD, null)
    ).rejects.toBe(gone);
  });
});
